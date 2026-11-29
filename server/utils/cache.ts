import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ArchType, CacheEntry, FileAnalysisMetadata, PackageFormat } from '../../shared/types.ts';
import { getStore } from './store.ts';
import { resolveConfinedPath } from './validation.ts';

const CACHE_DIR = path.resolve(process.cwd(), 'server', 'cache');
const CACHE_INDEX_PATH = path.resolve(CACHE_DIR, 'index.json');

let cacheIndex: Record<string, CacheEntry> = loadCacheIndex();

function ensureCacheDir(): void {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

function loadCacheIndex(): Record<string, CacheEntry> {
  try {
    ensureCacheDir();
    if (!fs.existsSync(CACHE_INDEX_PATH)) {
      fs.writeFileSync(CACHE_INDEX_PATH, JSON.stringify({}, null, 2), 'utf8');
      return {};
    }
    const raw = fs.readFileSync(CACHE_INDEX_PATH, 'utf8');
    return JSON.parse(raw) as Record<string, CacheEntry>;
  } catch {
    return {};
  }
}

function persistCacheIndex(): void {
  try {
    ensureCacheDir();
    const tmp = `${CACHE_INDEX_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cacheIndex, null, 2), 'utf8');
    fs.renameSync(tmp, CACHE_INDEX_PATH);
  } catch (err) {
    console.error('Failed to persist cache index:', err);
  }
}

export function buildCacheKey(
  packageId: string,
  arch: ArchType,
  androidApi: number,
  format: string,
): string {
  return crypto
    .createHash('sha256')
    .update(`${packageId}:${arch}:${androidApi}:${format}`)
    .digest('hex')
    .slice(0, 24);
}

export async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', (err) => reject(err));
  });
}

export function getCacheFilePath(cacheKey: string, extension: string): string {
  const safeKey = cacheKey.replace(/[^a-zA-Z0-9_-]/g, '');
  const safeExt = extension.replace(/[^a-zA-Z0-9]/g, '') || 'apk';
  return resolveConfinedPath(CACHE_DIR, `${safeKey}.${safeExt}`);
}

export function findValidCacheEntry(
  packageId: string,
  arch: ArchType,
  androidApi: number,
  format: string,
): CacheEntry | null {
  const key = buildCacheKey(packageId, arch, androidApi, format);
  const entry = cacheIndex[key];
  if (!entry) return null;

  if (new Date(entry.expiresAt).getTime() <= Date.now()) {
    deleteCacheEntry(key);
    return null;
  }

  try {
    const ext = path.extname(entry.filename).replace('.', '') || 'apk';
    const filePath = getCacheFilePath(key, ext);
    if (!fs.existsSync(filePath)) {
      delete cacheIndex[key];
      persistCacheIndex();
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

export function findLatestCacheForPackage(packageId: string): CacheEntry | null {
  const now = Date.now();
  const matches = Object.values(cacheIndex)
    .filter((e) => e.packageId === packageId && new Date(e.expiresAt).getTime() > now)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  for (const candidate of matches) {
    try {
      const ext = path.extname(candidate.filename).replace('.', '') || 'apk';
      const filePath = getCacheFilePath(candidate.cacheKey, ext);
      if (fs.existsSync(filePath)) {
        return candidate;
      }
    } catch {
      // skip
    }
  }
  return null;
}

export function getCacheEntryByKey(cacheKey: string): { entry: CacheEntry; filePath: string } | null {
  const safeKey = cacheKey.replace(/[^a-zA-Z0-9_-]/g, '');
  const entry = cacheIndex[safeKey];
  if (!entry) return null;
  if (new Date(entry.expiresAt).getTime() <= Date.now()) {
    deleteCacheEntry(safeKey);
    return null;
  }
  const ext = path.extname(entry.filename).replace('.', '') || 'apk';
  const filePath = getCacheFilePath(safeKey, ext);
  if (!fs.existsSync(filePath)) {
    delete cacheIndex[safeKey];
    persistCacheIndex();
    return null;
  }
  return { entry, filePath };
}

export async function storeInCache(params: {
  packageId: string;
  arch: ArchType;
  actualArch?: ArchType;
  androidApi: number;
  preferredFormat?: PackageFormat;
  format: string;
  sourceFilePath: string;
  filename: string;
  providerUsed: string;
  sourceUsed?: string;
  versionName?: string | null;
  certSha256?: string | null;
  isSplitArchive?: boolean;
  fallbackToArmv7?: boolean;
  fileInfo?: FileAnalysisMetadata;
  includesObb: boolean;
  splitCount: number;
}): Promise<CacheEntry> {
  ensureCacheDir();
  const store = getStore();
  const ttlMs = Math.max(1, store.cacheSettings.ttlHours) * 60 * 60 * 1000;
  const keyFormat = params.preferredFormat || params.format.toLowerCase();
  const cacheKey = buildCacheKey(params.packageId, params.arch, params.androidApi, keyFormat);
  const ext = path.extname(params.filename).replace('.', '') || 'apk';
  const destPath = getCacheFilePath(cacheKey, ext);

  fs.copyFileSync(params.sourceFilePath, destPath);
  const stat = fs.statSync(destPath);
  const sha256 = await computeFileSha256(destPath);

  const now = new Date();
  const entry: CacheEntry = {
    cacheKey,
    packageId: params.packageId,
    arch: params.arch,
    actualArch: params.actualArch || params.arch,
    androidApi: params.androidApi,
    preferredFormat: params.preferredFormat,
    format: params.format,
    filename: params.filename,
    sizeBytes: stat.size,
    sha256,
    certSha256: params.certSha256 ?? null,
    providerUsed: params.providerUsed,
    sourceUsed: params.sourceUsed || params.providerUsed,
    versionName: params.versionName ?? null,
    isSplitArchive: Boolean(params.isSplitArchive),
    fallbackToArmv7: Boolean(params.fallbackToArmv7),
    fileInfo: params.fileInfo,
    includesObb: params.includesObb,
    splitCount: params.splitCount,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
  };

  cacheIndex[cacheKey] = entry;
  enforceMaxCacheEntries(store.cacheSettings.maxEntries);
  persistCacheIndex();
  return entry;
}

export function deleteCacheEntry(cacheKey: string): void {
  const entry = cacheIndex[cacheKey];
  if (entry) {
    try {
      const ext = path.extname(entry.filename).replace('.', '') || 'apk';
      const filePath = getCacheFilePath(cacheKey, ext);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // ignore
    }
    delete cacheIndex[cacheKey];
    persistCacheIndex();
  }
}

function enforceMaxCacheEntries(maxEntries: number): void {
  const entries = Object.values(cacheIndex);
  if (entries.length <= maxEntries) return;
  const sorted = entries.sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  const toRemove = sorted.slice(0, entries.length - maxEntries);
  for (const item of toRemove) {
    deleteCacheEntry(item.cacheKey);
  }
}

export function cleanupExpiredCache(purgeAll = false): { removedCount: number } {
  const now = Date.now();
  let removedCount = 0;

  for (const [key, entry] of Object.entries(cacheIndex)) {
    if (purgeAll || new Date(entry.expiresAt).getTime() <= now) {
      try {
        const ext = path.extname(entry.filename).replace('.', '') || 'apk';
        const filePath = getCacheFilePath(key, ext);
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch {
        // ignore
      }
      delete cacheIndex[key];
      removedCount += 1;
    }
  }

  persistCacheIndex();
  return { removedCount };
}

export function listCacheEntries(): { entries: CacheEntry[]; totalBytes: number } {
  cleanupExpiredCache(false);
  const entries = Object.values(cacheIndex).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  const totalBytes = entries.reduce((sum, item) => sum + item.sizeBytes, 0);
  return { entries, totalBytes };
}

export function startCacheCleanupScheduler(): void {
  cleanupExpiredCache(false);
  const timer = setInterval(() => {
    cleanupExpiredCache(false);
  }, 30 * 60 * 1000);
  timer.unref();
}
