import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { RejectedFileInfo } from '../../shared/types.ts';
import { moveOrStreamFileWithSha256 } from './streaming.ts';
import { resolveConfinedPath } from './validation.ts';

const REJECTED_DIR = path.resolve(process.cwd(), 'server', 'rejected');
const REJECTED_META_PATH = path.resolve(REJECTED_DIR, 'latest.json');
const REJECTED_TTL_MS = 10 * 60 * 1000; // Keep last rejected file for 10 minutes

interface StoredRejectedRecord extends RejectedFileInfo {
  filePath: string;
}

let activeCleanupTimer: ReturnType<typeof setTimeout> | null = null;

function ensureRejectedDir(): void {
  fs.mkdirSync(REJECTED_DIR, { recursive: true });
}

function removeOtherRejectedFiles(keepPath?: string): void {
  try {
    ensureRejectedDir();
    const resolvedKeep = keepPath ? path.resolve(keepPath) : '';
    for (const item of fs.readdirSync(REJECTED_DIR, { withFileTypes: true })) {
      const full = path.join(REJECTED_DIR, item.name);
      if (path.resolve(full) === path.resolve(REJECTED_META_PATH)) continue;
      if (resolvedKeep && path.resolve(full) === resolvedKeep) continue;
      fs.rmSync(full, { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup errors
  }
}

export function clearRejectedFile(): void {
  if (activeCleanupTimer) {
    clearTimeout(activeCleanupTimer);
    activeCleanupTimer = null;
  }
  try {
    if (fs.existsSync(REJECTED_META_PATH)) {
      fs.unlinkSync(REJECTED_META_PATH);
    }
    removeOtherRejectedFiles();
  } catch {
    // ignore cleanup errors
  }
}

function scheduleRejectedCleanup(delayMs: number): void {
  if (activeCleanupTimer) {
    clearTimeout(activeCleanupTimer);
    activeCleanupTimer = null;
  }
  const safeDelay = Math.max(1000, delayMs);
  activeCleanupTimer = setTimeout(() => {
    clearRejectedFile();
  }, safeDelay);
  activeCleanupTimer.unref();
}

function sanitizeRejectedFilename(raw: string): string {
  const cleaned = path.basename(raw || 'rejected.bin').replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned || 'rejected.bin';
}

export async function saveLastRejectedFile(params: {
  sourceFilePath: string;
  filename?: string;
  packageId: string;
  reason: string;
  source: string;
  libArchs?: string[];
}): Promise<RejectedFileInfo | null> {
  try {
    if (!params.sourceFilePath || !fs.existsSync(params.sourceFilePath)) {
      return null;
    }

    ensureRejectedDir();
    clearRejectedFile();

    const id = crypto.randomUUID().slice(0, 12);
    const safeName = sanitizeRejectedFilename(params.filename || path.basename(params.sourceFilePath));
    const destPath = resolveConfinedPath(REJECTED_DIR, `${id}_${safeName}`);

    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(params.sourceFilePath).size;
    } catch {
      sizeBytes = 0;
    }

    if (sizeBytes === 0) {
      fs.writeFileSync(destPath, Buffer.alloc(0));
      try {
        fs.unlinkSync(params.sourceFilePath);
      } catch {
        // ignore
      }
    } else {
      const moved = await moveOrStreamFileWithSha256(params.sourceFilePath, destPath);
      sizeBytes = moved.sizeBytes;
    }

    const nowMs = Date.now();
    const record: StoredRejectedRecord = {
      id,
      filePath: destPath,
      filename: safeName,
      packageId: params.packageId,
      sizeBytes,
      reason: params.reason,
      source: params.source,
      libArchs: Array.isArray(params.libArchs) ? params.libArchs : [],
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + REJECTED_TTL_MS).toISOString(),
    };

    fs.writeFileSync(REJECTED_META_PATH, JSON.stringify(record, null, 2), 'utf8');
    scheduleRejectedCleanup(REJECTED_TTL_MS);

    const { filePath: _omit, ...info } = record;
    return info;
  } catch {
    return null;
  }
}

export function getLastRejectedFile(): { info: RejectedFileInfo; filePath: string } | null {
  try {
    if (!fs.existsSync(REJECTED_META_PATH)) return null;
    const raw = fs.readFileSync(REJECTED_META_PATH, 'utf8');
    const parsed = JSON.parse(raw) as StoredRejectedRecord;
    const expMs = new Date(parsed.expiresAt).getTime();
    if (!Number.isFinite(expMs) || expMs <= Date.now()) {
      clearRejectedFile();
      return null;
    }
    const confined = resolveConfinedPath(REJECTED_DIR, path.basename(parsed.filePath));
    if (!fs.existsSync(confined)) {
      clearRejectedFile();
      return null;
    }
    const remainingMs = expMs - Date.now();
    if (!activeCleanupTimer) {
      scheduleRejectedCleanup(remainingMs);
    }
    const { filePath: _omit, ...info } = parsed;
    return { info, filePath: confined };
  } catch {
    clearRejectedFile();
    return null;
  }
}
