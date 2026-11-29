import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_MAX_FILE_MB = 300;
const DEFAULT_MIN_FREE_DISK_MB = 1024;

export function getMaxFileMb(): number {
  const raw = Number(process.env.MAX_FILE_MB);
  if (Number.isFinite(raw) && raw >= 1) {
    return raw;
  }
  return DEFAULT_MAX_FILE_MB;
}

export function getMaxPackageBytes(): number {
  return Math.floor(getMaxFileMb() * 1024 * 1024);
}

export function getMinFreeDiskMb(): number {
  const raw = Number(process.env.MIN_FREE_DISK_MB);
  if (Number.isFinite(raw) && raw >= 1) {
    return raw;
  }
  return DEFAULT_MIN_FREE_DISK_MB;
}

export function getMinFreeDiskBytes(): number {
  return Math.floor(getMinFreeDiskMb() * 1024 * 1024);
}

export function getTmpBaseDir(): string {
  const configured = process.env.TMP_DIR?.trim();
  const dir = configured
    ? path.resolve(process.cwd(), configured)
    : path.resolve(process.cwd(), 'server', 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getCacheBaseDir(): string {
  const dir = path.resolve(process.cwd(), 'server', 'cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function getFreeDiskBytes(targetDir: string): Promise<number> {
  fs.mkdirSync(targetDir, { recursive: true });
  const stats = await fs.promises.statfs(targetDir);
  return Number(stats.bavail) * Number(stats.bsize);
}

export interface DiskSpaceCheckResult {
  ok: boolean;
  freeBytes: number;
  requiredBytes: number;
  minFreeBytes: number;
  expectedRequiredBytes: number;
  freeMb: number;
  requiredMb: number;
}

/**
 * Checks via `fs.statfs` that free disk space on both TMP_DIR and CACHE_DIR exceeds
 * both MIN_FREE_DISK_MB and 2x the expected file size (when available).
 */
export async function checkRequiredDiskSpace(
  expectedSizeBytes?: number | null,
): Promise<DiskSpaceCheckResult> {
  const [tmpFree, cacheFree] = await Promise.all([
    getFreeDiskBytes(getTmpBaseDir()),
    getFreeDiskBytes(getCacheBaseDir()),
  ]);
  const freeBytes = Math.min(tmpFree, cacheFree);
  const minFreeBytes = getMinFreeDiskBytes();
  const expectedRequiredBytes =
    typeof expectedSizeBytes === 'number' && Number.isFinite(expectedSizeBytes) && expectedSizeBytes > 0
      ? Math.ceil(expectedSizeBytes * 2)
      : 0;
  const requiredBytes = Math.max(minFreeBytes, expectedRequiredBytes);

  return {
    ok: freeBytes > requiredBytes,
    freeBytes,
    requiredBytes,
    minFreeBytes,
    expectedRequiredBytes,
    freeMb: Math.floor(freeBytes / (1024 * 1024)),
    requiredMb: Math.ceil(requiredBytes / (1024 * 1024)),
  };
}
