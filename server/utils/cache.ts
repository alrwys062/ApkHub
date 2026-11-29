import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ArchType, CacheEntry, FileAnalysisMetadata, PackageFormat } from '../../shared/types.ts';
import { appendLog, getStore } from './store.ts';
import { copyFileWithSha256Stream } from './streaming.ts';
import { resolveConfinedPath } from './validation.ts';

const CACHE_DIR = path.resolve(process.cwd(), 'server', 'cache');
const CACHE_INDEX_PATH = path.resolve(CACHE_DIR, 'index.json');
const TMP_DIR = path.resolve(process.cwd(), 'server', 'tmp');

export const MAX_CACHE_TOTAL_BYTES = (Number(process.env.MAX_CACHE_MB) || 400) * 1024 * 1024;
export const MAX_TMP_TOTAL_BYTES = (Number(process.env.MAX_TMP_MB) || 150) * 1024 * 1024;
const STALE_TMP_AGE_MS = 30 * 60 * 1000;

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

  // Stream copy + SHA256 computation in one disk pass (zero full-file RAM buffering)
  const { sizeBytes, sha256 } = await copyFileWithSha256Stream(params.sourceFilePath, destPath);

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
    sizeBytes,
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
  enforceMaxCacheEntries(store.cacheSettings.maxEntries, cacheKey);
  enforceCacheSizeLimit(cacheKey);
  persistCacheIndex();
  return entry;
}

export function deleteCacheEntry(cacheKey: string, skipPersist = false): void {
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
    if (!skipPersist) {
      persistCacheIndex();
    }
  }
}

function enforceMaxCacheEntries(maxEntries: number, preserveKey?: string): void {
  const entries = Object.values(cacheIndex);
  if (entries.length <= maxEntries) return;
  const sorted = entries
    .filter((e) => e.cacheKey !== preserveKey)
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  const removeCount = entries.length - maxEntries;
  for (const item of sorted.slice(0, removeCount)) {
    deleteCacheEntry(item.cacheKey, true);
  }
}

function removeOrphanCacheFiles(): number {
  ensureCacheDir();
  const validPaths = new Set<string>([CACHE_INDEX_PATH]);
  for (const entry of Object.values(cacheIndex)) {
    try {
      const ext = path.extname(entry.filename).replace('.', '') || 'apk';
      validPaths.add(getCacheFilePath(entry.cacheKey, ext));
    } catch {
      // ignore
    }
  }

  let reclaimedBytes = 0;
  try {
    for (const file of fs.readdirSync(CACHE_DIR, { withFileTypes: true })) {
      const fullPath = path.join(CACHE_DIR, file.name);
      if (validPaths.has(fullPath)) continue;
      if (file.name === 'index.json.tmp') continue;
      try {
        if (file.isDirectory()) {
          reclaimedBytes += getPathSizeBytes(fullPath);
          fs.rmSync(fullPath, { recursive: true, force: true });
        } else if (file.isFile()) {
          reclaimedBytes += fs.statSync(fullPath).size;
          fs.unlinkSync(fullPath);
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  return reclaimedBytes;
}

export function enforceCacheSizeLimit(preserveKey?: string): { removedCount: number; reclaimedBytes: number } {
  let removedCount = 0;
  let reclaimedBytes = removeOrphanCacheFiles();

  const entries = Object.values(cacheIndex);
  let totalBytes = entries.reduce((sum, e) => sum + (e.sizeBytes || 0), 0);

  if (totalBytes > MAX_CACHE_TOTAL_BYTES) {
    const oldestFirst = entries
      .filter((e) => e.cacheKey !== preserveKey)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    for (const entry of oldestFirst) {
      if (totalBytes <= MAX_CACHE_TOTAL_BYTES) break;
      totalBytes -= entry.sizeBytes || 0;
      reclaimedBytes += entry.sizeBytes || 0;
      removedCount += 1;
      deleteCacheEntry(entry.cacheKey, true);
    }
  }

  if (removedCount > 0 || reclaimedBytes > 0) {
    persistCacheIndex();
    appendLog({
      level: 'info',
      source: 'cache-cleanup',
      message: `Cache auto-cleanup evicted ${removedCount} entries and reclaimed ${(reclaimedBytes / (1024 * 1024)).toFixed(2)} MB (cap ${(MAX_CACHE_TOTAL_BYTES / (1024 * 1024)).toFixed(0)} MB).`,
    });
  }

  return { removedCount, reclaimedBytes };
}

function getPathSizeBytes(targetPath: string): number {
  try {
    const stat = fs.statSync(targetPath);
    if (stat.isFile()) return stat.size;
    if (!stat.isDirectory()) return 0;
    let total = 0;
    for (const item of fs.readdirSync(targetPath, { withFileTypes: true })) {
      total += getPathSizeBytes(path.join(targetPath, item.name));
    }
    return total;
  } catch {
    return 0;
  }
}

export function cleanupTempDir(activeJobIds?: Set<string>): { removedCount: number; reclaimedBytes: number } {
  try {
    fs.mkdirSync(TMP_DIR, { recursive: true });
    const entries = fs.readdirSync(TMP_DIR, { withFileTypes: true });
    const now = Date.now();
    let removedCount = 0;
    let reclaimedBytes = 0;

    const remaining: Array<{ name: string; fullPath: string; sizeBytes: number; mtimeMs: number; active: boolean }> = [];

    for (const entry of entries) {
      const fullPath = path.join(TMP_DIR, entry.name);
      const isActive = Boolean(activeJobIds?.has(entry.name));
      let mtimeMs = now;
      try {
        mtimeMs = fs.statSync(fullPath).mtimeMs;
      } catch {
        continue;
      }
      const sizeBytes = getPathSizeBytes(fullPath);

      if (!isActive && now - mtimeMs >= STALE_TMP_AGE_MS) {
        try {
          fs.rmSync(fullPath, { recursive: true, force: true });
          removedCount += 1;
          reclaimedBytes += sizeBytes;
        } catch {
          // ignore
        }
      } else {
        remaining.push({ name: entry.name, fullPath, sizeBytes, mtimeMs, active: isActive });
      }
    }

    let totalTmpBytes = remaining.reduce((sum, r) => sum + r.sizeBytes, 0);
    if (totalTmpBytes > MAX_TMP_TOTAL_BYTES) {
      const evictable = remaining
        .filter((r) => !r.active)
        .sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const item of evictable) {
        if (totalTmpBytes <= MAX_TMP_TOTAL_BYTES) break;
        try {
          fs.rmSync(item.fullPath, { recursive: true, force: true });
          totalTmpBytes -= item.sizeBytes;
          removedCount += 1;
          reclaimedBytes += item.sizeBytes;
        } catch {
          // ignore
        }
      }
    }

    if (removedCount > 0) {
      appendLog({
        level: 'info',
        source: 'tmp-cleanup',
        message: `Removed ${removedCount} stale/oversized tmp items (${(reclaimedBytes / (1024 * 1024)).toFixed(2)} MB reclaimed).`,
      });
    }

    return { removedCount, reclaimedBytes };
  } catch {
    return { removedCount: 0, reclaimedBytes: 0 };
  }
}

export function cleanupExpiredCache(purgeAll = false): { removedCount: number } {
  const now = Date.now();
  let removedCount = 0;

  for (const [key, entry] of Object.entries(cacheIndex)) {
    if (purgeAll || new Date(entry.expiresAt).getTime() <= now) {
      deleteCacheEntry(key, true);
      removedCount += 1;
    }
  }

  persistCacheIndex();
  const limitRes = enforceCacheSizeLimit();
  if (purgeAll) {
    cleanupTempDir();
  }
  return { removedCount: removedCount + limitRes.removedCount };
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
  cleanupTempDir();
  const timer = setInterval(() => {
    cleanupExpiredCache(false);
    cleanupTempDir();
  }, 10 * 60 * 1000);
  timer.unref();
}
