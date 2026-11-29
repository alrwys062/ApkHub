import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  BlockedPackageEntry,
  BrokenSourceReportEntry,
  BrokenSourceSummary,
  DownloadLogEntry,
  ErrorLogEntry,
  ProviderConfig,
  ReportEntry,
} from '../../shared/types.ts';

export interface PersistedAdminSession {
  jti: string;
  iat: number;
  exp: number;
}

export interface StoreSchema {
  adminPasswordHash: string | null;
  jwtSigningSecret: string;
  adminSessions: PersistedAdminSession[];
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
  downloadLogs: DownloadLogEntry[];
  reports: ReportEntry[];
  brokenSourceReports: BrokenSourceReportEntry[];
}

const DATA_DIR = path.resolve(process.cwd(), 'server', 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'store.json');

function hasGooglePlayEnv(): boolean {
  return Boolean(process.env.GOOGLE_EMAIL?.trim() && process.env.GOOGLE_AAS_TOKEN?.trim());
}

const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    id: 'apkeep',
    name: 'apkeep',
    descriptionAr: 'أداة Rust عالية السرعة (APKPure بمهلة نشاط 60ث / حد أقصى 8د، ثم F-Droid بعد التحقق)',
    descriptionEn: 'Fast Rust downloader (APKPure with 60s stall / 8m max timeout, then F-Droid via HEAD check)',
    enabled: true,
    priority: 1,
    sourcesLabel: 'APKPure (Default) · F-Droid (Verified)',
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
    id: 'google-play',
    name: 'google-play',
    descriptionAr: 'تحميل مباشر عبر apkeep -d google-play (يعمل فقط عند ضبط GOOGLE_EMAIL و GOOGLE_AAS_TOKEN)',
    descriptionEn: 'Direct Google Play via apkeep (active only when GOOGLE_EMAIL & GOOGLE_AAS_TOKEN exist)',
    enabled: hasGooglePlayEnv(),
    priority: 3,
    sourcesLabel: 'Google Play (Credentials Env)',
  },
  {
    id: 'aurora-dispenser',
    name: 'Aurora Dispenser & Public Repo',
    descriptionAr: 'خيار أخير (مهلة 10 ثوانٍ): جلسة Aurora مجهولة + مستودع F-Droid الرسمي',
    descriptionEn: 'Last fallback (10s timeout): Aurora anonymous dispenser & verified F-Droid repo',
    enabled: true,
    priority: 4,
    sourcesLabel: 'Aurora Dispenser · F-Droid (Last Option)',
  },
  {
    id: 'gplaycli',
    name: 'gplaycli',
    descriptionAr: 'معطّل نهائياً بسبب خطأ TypeError ثابت',
    descriptionEn: 'Permanently disabled due to fixed upstream TypeError',
    enabled: false,
    hidden: true,
    priority: 99,
    sourcesLabel: 'Disabled Permanently',
  },
];

function createDefaultStore(): StoreSchema {
  const envTtl = Number(process.env.CACHE_TTL_HOURS);
  return {
    adminPasswordHash: null,
    jwtSigningSecret: crypto.randomBytes(32).toString('hex'),
    adminSessions: [],
    providers: DEFAULT_PROVIDERS.map((p) => ({
      ...p,
      enabled: p.id === 'google-play' ? hasGooglePlayEnv() : p.enabled,
    })),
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
    downloadLogs: [],
    reports: [],
    brokenSourceReports: [],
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
    const now = Date.now();
    const validSessions = Array.isArray(parsed.adminSessions)
      ? parsed.adminSessions.filter((s) => s && typeof s.jti === 'string' && typeof s.exp === 'number' && s.exp > now)
      : [];

    const googlePlayConfigured = hasGooglePlayEnv();

    const loaded: StoreSchema = {
      adminPasswordHash: parsed.adminPasswordHash ?? null,
      jwtSigningSecret:
        typeof parsed.jwtSigningSecret === 'string' && parsed.jwtSigningSecret.length >= 32
          ? parsed.jwtSigningSecret
          : defaults.jwtSigningSecret,
      adminSessions: validSessions,
      providers:
        Array.isArray(parsed.providers) && parsed.providers.length > 0
          ? DEFAULT_PROVIDERS.map((def) => {
              const saved = parsed.providers?.find((p) => p.id === def.id);
              if (def.id === 'gplaycli') {
                return { ...def, enabled: false, hidden: true, priority: 99 };
              }
              if (def.id === 'google-play') {
                return {
                  ...def,
                  enabled: googlePlayConfigured ? (saved ? saved.enabled : true) : false,
                  priority: saved ? saved.priority : def.priority,
                };
              }
              if (def.id === 'aurora-dispenser') {
                return {
                  ...def,
                  enabled: saved ? saved.enabled : def.enabled,
                  priority: saved && saved.priority >= 4 ? saved.priority : 4,
                };
              }
              return saved
                ? { ...def, enabled: saved.enabled, priority: saved.priority }
                : { ...def };
            })
          : defaults.providers,
      blockedPackages: Array.isArray(parsed.blockedPackages) ? parsed.blockedPackages : [],
      stats: { ...defaults.stats, ...(parsed.stats || {}) },
      proxies: {
        defaultProxy: parsed.proxies?.defaultProxy ?? '',
        byCountry: parsed.proxies?.byCountry ?? {},
      },
      cacheSettings: { ...defaults.cacheSettings, ...(parsed.cacheSettings || {}) },
      errorLogs: Array.isArray(parsed.errorLogs) ? parsed.errorLogs : [],
      downloadLogs: Array.isArray(parsed.downloadLogs) ? parsed.downloadLogs : [],
      reports: Array.isArray(parsed.reports) ? parsed.reports : [],
      brokenSourceReports: Array.isArray(parsed.brokenSourceReports)
        ? parsed.brokenSourceReports
        : [],
    };

    if (!parsed.jwtSigningSecret) {
      fs.writeFileSync(STORE_PATH, JSON.stringify(loaded, null, 2), 'utf8');
    }
    return loaded;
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

export function appendDownloadLog(entry: Omit<DownloadLogEntry, 'id' | 'timestamp'>): void {
  const full: DownloadLogEntry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...entry,
  };
  storeState.downloadLogs.unshift(full);
  if (storeState.downloadLogs.length > 300) {
    storeState.downloadLogs = storeState.downloadLogs.slice(0, 300);
  }
  saveStore();
}

export function appendBrokenSourceReport(
  entry: Omit<BrokenSourceReportEntry, 'id' | 'timestamp'>,
): BrokenSourceReportEntry {
  const full: BrokenSourceReportEntry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...entry,
  };
  storeState.brokenSourceReports.unshift(full);
  if (storeState.brokenSourceReports.length > 500) {
    storeState.brokenSourceReports = storeState.brokenSourceReports.slice(0, 500);
  }
  saveStore();
  return full;
}

export function getBrokenSourceSummary(): BrokenSourceSummary[] {
  const map = new Map<
    string,
    {
      sourceId: string;
      sourceName: string;
      count: number;
      lastReportedAt: string;
      packages: string[];
    }
  >();

  for (const item of storeState.brokenSourceReports) {
    const existing = map.get(item.sourceId);
    if (!existing) {
      map.set(item.sourceId, {
        sourceId: item.sourceId,
        sourceName: item.sourceName,
        count: 1,
        lastReportedAt: item.timestamp,
        packages: [item.packageId],
      });
    } else {
      existing.count += 1;
      if (new Date(item.timestamp).getTime() > new Date(existing.lastReportedAt).getTime()) {
        existing.lastReportedAt = item.timestamp;
      }
      if (!existing.packages.includes(item.packageId) && existing.packages.length < 5) {
        existing.packages.push(item.packageId);
      }
    }
  }

  return Array.from(map.values())
    .sort((a, b) => b.count - a.count)
    .map((x) => ({
      sourceId: x.sourceId,
      sourceName: x.sourceName,
      count: x.count,
      lastReportedAt: x.lastReportedAt,
      recentPackages: x.packages,
    }));
}

export function clearBrokenSourceReports(sourceId?: string): void {
  if (sourceId) {
    storeState.brokenSourceReports = storeState.brokenSourceReports.filter(
      (r) => r.sourceId !== sourceId,
    );
  } else {
    storeState.brokenSourceReports = [];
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

function getJwtSecret(): string {
  return (
    process.env.JWT_SECRET?.trim() ||
    process.env.ADMIN_SESSION_SECRET?.trim() ||
    storeState.jwtSigningSecret
  );
}

/**
 * Issues an HS256 JWT token and persists the session record (`jti`, `iat`, `exp`) in store.json
 * so sessions remain valid across server restarts and can be revoked on logout.
 */
export function signAdminToken(): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + 12 * 60 * 60; // 12 hours
  const jti = crypto.randomUUID();

  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'admin',
      role: 'admin',
      iat: nowSec,
      exp: expSec,
      jti,
    }),
    'utf8',
  ).toString('base64url');

  const signingInput = `${header}.${payload}`;
  const signature = crypto
    .createHmac('sha256', getJwtSecret())
    .update(signingInput)
    .digest('base64url');

  const nowMs = nowSec * 1000;
  storeState.adminSessions = storeState.adminSessions
    .filter((s) => s.exp > nowMs)
    .slice(0, 50);
  storeState.adminSessions.push({
    jti,
    iat: nowMs,
    exp: expSec * 1000,
  });
  saveStore();

  return `${signingInput}.${signature}`;
}

export function verifyAdminToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [header, payloadB64, sig] = parts;
  if (!header || !payloadB64 || !sig) return false;

  const expectedSig = crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${header}.${payloadB64}`)
    .digest('base64url');

  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return false;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
      jti?: string;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.role !== 'admin' || typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      return false;
    }
    if (!payload.jti) return false;
    const activeSession = storeState.adminSessions.find(
      (s) => s.jti === payload.jti && s.exp > Date.now(),
    );
    return Boolean(activeSession);
  } catch {
    return false;
  }
}

export function revokeAdminToken(token: string): void {
  const parts = token.split('.');
  if (parts.length !== 3) return;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      jti?: string;
    };
    if (!payload.jti) return;
    storeState.adminSessions = storeState.adminSessions.filter((s) => s.jti !== payload.jti);
    saveStore();
  } catch {
    // ignore malformed token on logout
  }
}
