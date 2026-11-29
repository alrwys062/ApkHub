import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ArchType, CacheEntry, FileAnalysisMetadata, PackageFormat } from '../../shared/types.ts';
import { appendLog, getStore } from './store.ts';
import {
  getCacheBaseDir,
  getFreeDiskBytes,
  getMaxFileMb,
  getMinFreeDiskBytes,
  getTmpBaseDir,
} from './storageConfig.ts';
import { computeFileSha256Stream, moveOrStreamFileWithSha256 } from './streaming.ts';
import { resolveConfinedPath } from './validation.ts';

const CACHE_DIR = getCacheBaseDir();
const CACHE_INDEX_PATH = path.resolve(CACHE_DIR, 'index.json');
const MAX_RETENTION_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours hard maximum
const STALE_TMP_AGE_MS = 30 * 60 * 1000; // Inactive tmp dirs removed after 30m

export function getMaxCacheTotalBytes(): number {
  const configuredMb = Number(process.env.MAX_CACHE_MB);
  if (Number.isFinite(configuredMb) && configuredMb > 0) {
    return Math.floor(configuredMb * 1024 * 1024);
  }
  return Math.max(400, Math.round(getMaxFileMb() * 2)) * 1024 * 1024;
}

export function getMaxTmpTotalBytes(): number {
  const configuredMb = Number(process.env.MAX_TMP_MB);
  if (Number.isFinite(configuredMb) && configuredMb > 0) {
    return Math.floor(configuredMb * 1024 * 1024);
  }
  return Math.max(150, Math.round(getMaxFileMb() * 1.25)) * 1024 * 1024;
}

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

function isCacheEntryExpired(entry: CacheEntry, now = Date.now()): boolean {
  const expMs = new Date(entry.expiresAt).getTime();
  const createdMs = new Date(entry.createdAt).getTime();
  if (!Number.isFinite(expMs) || expMs <= now) return true;
  if (Number.isFinite(createdMs) && now - createdMs >= MAX_RETENTION_AGE_MS) return true;
  return false;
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
  return computeFileSha256Stream(filePath);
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

  if (isCacheEntryExpired(entry)) {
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
    .filter((e) => e.packageId === packageId && !isCacheEntryExpired(e, now))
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
  if (isCacheEntryExpired(entry)) {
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
  precomputedSha256?: string | null;
  filename: string;
  providerUsed: string;
  sourceUsed?: string;
  versionName?: string | null;
  certSha256?: string | null;
  isSplitArchive?: boolean;
  fallbackToArmv7?: boolean;
  archWarningAr?: string | null;
  archWarningEn?: string | null;
  fileInfo?: FileAnalysisMetadata;
  includesObb: boolean;
  splitCount: number;
}): Promise<CacheEntry> {
  ensureCacheDir();
  const store = getStore();
  const ttlHours = Math.min(24, Math.max(1, store.cacheSettings.ttlHours || 24));
  const ttlMs = ttlHours * 60 * 60 * 1000;
  const keyFormat = params.preferredFormat || params.format.toLowerCase();
  const cacheKey = buildCacheKey(params.packageId, params.arch, params.androidApi, keyFormat);
  const ext = path.extname(params.filename).replace('.', '') || 'apk';
  const destPath = getCacheFilePath(cacheKey, ext);

  // Instant zero-copy move on same filesystem (fallback to 64KB stream copy + unlink across mounts)
  const { sizeBytes, sha256 } = await moveOrStreamFileWithSha256(
    params.sourceFilePath,
    destPath,
    params.precomputedSha256,
  );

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
    archWarningAr: params.archWarningAr ?? null,
    archWarningEn: params.archWarningEn ?? null,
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

  const maxCacheBytes = getMaxCacheTotalBytes();
  const entries = Object.values(cacheIndex);
  let totalBytes = entries.reduce((sum, e) => sum + (e.sizeBytes || 0), 0);

  if (totalBytes > maxCacheBytes) {
    const oldestFirst = entries
      .filter((e) => e.cacheKey !== preserveKey)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    for (const entry of oldestFirst) {
      if (totalBytes <= maxCacheBytes) break;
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
      message: `Cache auto-cleanup evicted ${removedCount} entries and reclaimed ${(reclaimedBytes / (1024 * 1024)).toFixed(2)} MB (cap ${(maxCacheBytes / (1024 * 1024)).toFixed(0)} MB).`,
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
    const tmpDir = getTmpBaseDir();
    const entries = fs.readdirSync(tmpDir, { withFileTypes: true });
    const now = Date.now();
    let removedCount = 0;
    let reclaimedBytes = 0;

    const remaining: Array<{ name: string; fullPath: string; sizeBytes: number; mtimeMs: number; active: boolean }> = [];

    for (const entry of entries) {
      const fullPath = path.join(tmpDir, entry.name);
      const isActive = Boolean(activeJobIds?.has(entry.name));
      let mtimeMs = now;
      try {
        mtimeMs = fs.statSync(fullPath).mtimeMs;
      } catch {
        continue;
      }
      const sizeBytes = getPathSizeBytes(fullPath);
      const ageMs = now - mtimeMs;

      // Hard 24h cap for all temp items, and 30m cap for inactive leftovers
      if (ageMs >= MAX_RETENTION_AGE_MS || (!isActive && ageMs >= STALE_TMP_AGE_MS)) {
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

    const maxTmpBytes = getMaxTmpTotalBytes();
    let totalTmpBytes = remaining.reduce((sum, r) => sum + r.sizeBytes, 0);
    if (totalTmpBytes > maxTmpBytes) {
      const evictable = remaining
        .filter((r) => !r.active)
        .sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const item of evictable) {
        if (totalTmpBytes <= maxTmpBytes) break;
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
    if (purgeAll || isCacheEntryExpired(entry, now)) {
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

/**
 * Checks free disk space on TMP_DIR and CACHE_DIR using `fs.statfs`.
 * Whenever free space is below MIN_FREE_DISK_MB (or optional `requiredBytes`),
 * deletes oldest inactive TMP_DIR items and cache entries first until space recovers.
 */
export async function ensureDiskSpaceAndCleanup(params?: {
  activeJobIds?: Set<string>;
  requiredBytes?: number;
}): Promise<{ freeBytes: number; removedCount: number; reclaimedBytes: number }> {
  const activeJobIds = params?.activeJobIds;
  cleanupExpiredCache(false);
  cleanupTempDir(activeJobIds);

  const tmpDir = getTmpBaseDir();
  const getCurrentFree = async () => {
    const [tmpFree, cacheFree] = await Promise.all([
      getFreeDiskBytes(tmpDir),
      getFreeDiskBytes(CACHE_DIR),
    ]);
    return Math.min(tmpFree, cacheFree);
  };

  let freeBytes = await getCurrentFree();
  const targetBytes = Math.max(getMinFreeDiskBytes(), params?.requiredBytes ?? 0);

  if (freeBytes > targetBytes) {
    return { freeBytes, removedCount: 0, reclaimedBytes: 0 };
  }

  type EvictCandidate =
    | { kind: 'tmp'; fullPath: string; sizeBytes: number; timestampMs: number }
    | { kind: 'cache'; cacheKey: string; sizeBytes: number; timestampMs: number };

  const candidates: EvictCandidate[] = [];

  try {
    for (const item of fs.readdirSync(tmpDir, { withFileTypes: true })) {
      if (activeJobIds?.has(item.name)) continue;
      const fullPath = path.join(tmpDir, item.name);
      try {
        const stat = fs.statSync(fullPath);
        candidates.push({
          kind: 'tmp',
          fullPath,
          sizeBytes: getPathSizeBytes(fullPath),
          timestampMs: stat.mtimeMs,
        });
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }

  for (const entry of Object.values(cacheIndex)) {
    candidates.push({
      kind: 'cache',
      cacheKey: entry.cacheKey,
      sizeBytes: entry.sizeBytes || 0,
      timestampMs: new Date(entry.createdAt).getTime() || 0,
    });
  }

  candidates.sort((a, b) => a.timestampMs - b.timestampMs);

  let removedCount = 0;
  let reclaimedBytes = 0;

  for (const candidate of candidates) {
    if (freeBytes > targetBytes) break;

    if (candidate.kind === 'tmp') {
      try {
        if (fs.existsSync(candidate.fullPath)) {
          fs.rmSync(candidate.fullPath, { recursive: true, force: true });
          removedCount += 1;
          reclaimedBytes += candidate.sizeBytes;
        }
      } catch {
        // ignore
      }
    } else {
      deleteCacheEntry(candidate.cacheKey, true);
      removedCount += 1;
      reclaimedBytes += candidate.sizeBytes;
    }

    freeBytes = await getCurrentFree();
  }

  if (removedCount > 0) {
    persistCacheIndex();
    appendLog({
      level: 'warn',
      source: 'disk-cleanup',
      message: `Low disk space cleanup evicted ${removedCount} oldest tmp/cache items (${(reclaimedBytes / (1024 * 1024)).toFixed(2)} MB reclaimed; free disk now ${(freeBytes / (1024 * 1024)).toFixed(0)} MB).`,
    });
  }

  return { freeBytes, removedCount, reclaimedBytes };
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
  void ensureDiskSpaceAndCleanup().catch(() => {
    cleanupExpiredCache(false);
    cleanupTempDir();
  });
  const timer = setInterval(() => {
    void ensureDiskSpaceAndCleanup().catch(() => {
      cleanupExpiredCache(false);
      cleanupTempDir();
    });
  }, 5 * 60 * 1000);
  timer.unref();
}
