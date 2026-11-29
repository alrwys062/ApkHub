import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  BlockedPackageEntry,
  ErrorLogEntry,
  ProviderConfig,
  ReportEntry,
} from '../../shared/types.ts';

export interface StoreSchema {
  adminPasswordHash: string | null;
  providers: ProviderConfig[];
  blockedPackages: BlockedPackageEntry[];
  stats: {
    totalLookups: number;
    totalDownloads: number;
    cacheHits: number;
    blockedAttempts: number;
    paidRejected: number;
  };
  proxies: {
    defaultProxy: string;
    byCountry: Record<string, string>;
  };
  cacheSettings: {
    ttlHours: number;
    maxEntries: number;
  };
  errorLogs: ErrorLogEntry[];
  reports: ReportEntry[];
}

const DATA_DIR = path.resolve(process.cwd(), 'server', 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'store.json');

const SESSION_SIGNING_SECRET =
  process.env.ADMIN_SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    id: 'apkeep',
    name: 'apkeep',
    descriptionAr: 'أداة Rust عالية السرعة تدعم Google Play و APKPure و F-Droid و Huawei AppGallery',
    descriptionEn: 'Fast Rust downloader supporting Google Play, APKPure, F-Droid & Huawei AppGallery',
    enabled: true,
    priority: 1,
    sourcesLabel: 'Google Play · APKPure · F-Droid · AppGallery',
  },
  {
    id: 'gplayapi',
    name: 'gplayapi',
    descriptionAr: 'بروتوكول Aurora Store لجلب تفاصيل التطبيق وتحميل الحزم بحساب مجهول',
    descriptionEn: 'Aurora Store Finsky protocol for fetching metadata and anonymous APK/Split/OBB delivery',
    enabled: true,
    priority: 2,
    sourcesLabel: 'Google Play Finsky (Anonymous)',
  },
  {
    id: 'gplaycli',
    name: 'gplaycli',
    descriptionAr: 'عميل Python احتياطي لتحميل حزم Google Play عبر سطر الأوامر',
    descriptionEn: 'Python CLI fallback provider for Google Play package retrieval',
    enabled: true,
    priority: 3,
    sourcesLabel: 'Google Play CLI',
  },
  {
    id: 'aurora-dispenser',
    name: 'Aurora Dispenser & Public Repo',
    descriptionAr: 'توليد جلسة Aurora مجهولة + التحقق من مستودعات F-Droid المباشرة',
    descriptionEn: 'Aurora Store anonymous token dispenser & direct F-Droid verified repo fallback',
    enabled: true,
    priority: 4,
    sourcesLabel: 'Aurora Dispenser · F-Droid Repo',
  },
];

function createDefaultStore(): StoreSchema {
  const envTtl = Number(process.env.CACHE_TTL_HOURS);
  return {
    adminPasswordHash: null,
    providers: DEFAULT_PROVIDERS.map((p) => ({ ...p })),
    blockedPackages: [],
    stats: {
      totalLookups: 0,
      totalDownloads: 0,
      cacheHits: 0,
      blockedAttempts: 0,
      paidRejected: 0,
    },
    proxies: {
      defaultProxy: '',
      byCountry: {},
    },
    cacheSettings: {
      ttlHours: Number.isFinite(envTtl) && envTtl >= 1 && envTtl <= 168 ? envTtl : 24,
      maxEntries: 150,
    },
    errorLogs: [],
    reports: [],
  };
}

let storeState: StoreSchema = loadStoreFromDisk();

function loadStoreFromDisk(): StoreSchema {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(STORE_PATH)) {
      const initial = createDefaultStore();
      fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2), 'utf8');
      return initial;
    }
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoreSchema>;
    const defaults = createDefaultStore();
    return {
      adminPasswordHash: parsed.adminPasswordHash ?? null,
      providers:
        Array.isArray(parsed.providers) && parsed.providers.length > 0
          ? parsed.providers
          : defaults.providers,
      blockedPackages: Array.isArray(parsed.blockedPackages) ? parsed.blockedPackages : [],
      stats: { ...defaults.stats, ...(parsed.stats || {}) },
      proxies: {
        defaultProxy: parsed.proxies?.defaultProxy ?? '',
        byCountry: parsed.proxies?.byCountry ?? {},
      },
      cacheSettings: { ...defaults.cacheSettings, ...(parsed.cacheSettings || {}) },
      errorLogs: Array.isArray(parsed.errorLogs) ? parsed.errorLogs : [],
      reports: Array.isArray(parsed.reports) ? parsed.reports : [],
    };
  } catch {
    return createDefaultStore();
  }
}

export function saveStore(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(storeState, null, 2), 'utf8');
    fs.renameSync(tmpPath, STORE_PATH);
  } catch (err) {
    console.error('Failed to persist store:', err);
  }
}

export function getStore(): StoreSchema {
  return storeState;
}

export function appendLog(entry: Omit<ErrorLogEntry, 'id' | 'timestamp'>): void {
  const full: ErrorLogEntry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...entry,
  };
  storeState.errorLogs.unshift(full);
  if (storeState.errorLogs.length > 200) {
    storeState.errorLogs = storeState.errorLogs.slice(0, 200);
  }
  saveStore();
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyScryptPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function verifyAdminCredential(password: string): boolean {
  const envPass = process.env.ADMIN_PASSWORD?.trim();
  if (envPass) {
    const a = Buffer.from(password, 'utf8');
    const b = Buffer.from(envPass, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  if (storeState.adminPasswordHash) {
    return verifyScryptPassword(password, storeState.adminPasswordHash);
  }
  return false;
}

export function isAdminConfigured(): boolean {
  return Boolean(process.env.ADMIN_PASSWORD?.trim() || storeState.adminPasswordHash);
}

export function signAdminToken(): string {
  const payload = {
    role: 'admin',
    iat: Date.now(),
    exp: Date.now() + 12 * 60 * 60 * 1000, // 12 hours
    jti: crypto.randomUUID(),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAdminToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return false;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(encoded)
    .digest('base64url');

  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return false;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return payload.role === 'admin' && typeof payload.exp === 'number' && payload.exp > Date.now();
  } catch {
    return false;
  }
}
