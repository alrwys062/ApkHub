import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { summarizeSingleLineError } from './bundler.ts';

const execFileAsync = promisify(execFile);

export const APKEEP_STALL_TIMEOUT_MS = 60_000; // Fail if output size does not grow for 60s
export const APKEEP_MAX_DURATION_MS = 8 * 60_000; // Hard cap 8 minutes total

export async function hasApkeepBinary(): Promise<boolean> {
  try {
    await execFileAsync('which', ['apkeep'], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export function getDirectoryBytesRecursive(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        total += getDirectoryBytesRecursive(fullPath);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(fullPath).size;
        } catch {
          // ignore racing temp file removal
        }
      }
    }
  } catch {
    // ignore transient directory read error
  }
  return total;
}

function parseUnitMultiplier(unit: string): number {
  const u = unit.toLowerCase();
  if (u === 'gb' || u === 'gib') return 1024 * 1024 * 1024;
  if (u === 'mb' || u === 'mib') return 1024 * 1024;
  if (u === 'kb' || u === 'kib') return 1024;
  return 1;
}

export function parseReportedTotalBytes(text: string): number | null {
  // Matches patterns like "12.4 MiB / 45.0 MiB" or "12.4MB/45.0MB"
  const ratioMatch = text.match(
    /(\d+(?:\.\d+)?)\s*(GiB|GB|MiB|MB|KiB|KB|B)\s*\/\s*(\d+(?:\.\d+)?)\s*(GiB|GB|MiB|MB|KiB|KB|B)/i,
  );
  if (ratioMatch) {
    const total = Number(ratioMatch[3]) * parseUnitMultiplier(ratioMatch[4]);
    if (Number.isFinite(total) && total > 0) return total;
  }
  return null;
}

export function parseReportedPercent(text: string): number | null {
  const pctMatch = text.match(/(\d{1,3})(?:\.\d+)?\s*%/);
  if (!pctMatch) return null;
  const val = Number(pctMatch[1]);
  if (Number.isFinite(val) && val >= 0 && val <= 100) return val;
  return null;
}

export function computeBytesProgressPercent(params: {
  downloadedBytes: number;
  expectedTotalBytes: number | null;
  reportedPercent: number | null;
}): number {
  const { downloadedBytes, expectedTotalBytes, reportedPercent } = params;
  if (expectedTotalBytes && expectedTotalBytes > 0 && downloadedBytes > 0) {
    const raw = Math.round((downloadedBytes / expectedTotalBytes) * 100);
    return Math.max(15, Math.min(89, 15 + Math.round(raw * 0.74)));
  }
  if (reportedPercent !== null) {
    return Math.max(15, Math.min(89, 15 + Math.round(reportedPercent * 0.74)));
  }
  if (downloadedBytes <= 0) return 15;
  // Smooth monotonic curve as bytes accumulate on disk even when upstream omits Content-Length
  const mb = downloadedBytes / (1024 * 1024);
  return Math.max(16, Math.min(88, Math.round(16 + (72 * mb) / (mb + 25))));
}

export interface ActivitySpawnResult {
  ok: boolean;
  stdout?: string;
  error?: string;
  timedOut?: boolean;
  stallTimedOut?: boolean;
  maxTimedOut?: boolean;
}

/**
 * Spawns `command` and fails ONLY if:
 * 1) the file size inside `outDir` fails to grow for `stallTimeoutMs` (default 60s), OR
 * 2) total execution exceeds `maxDurationMs` (default 8m), OR
 * 3) parent `signal` aborts.
 * Reports live MB & calculated percentage via `onProgress`.
 */
export async function runCommandWithActivityTimeout(params: {
  command: string;
  args: string[];
  outDir: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  sourceLabel: string;
  stallTimeoutMs?: number;
  maxDurationMs?: number;
  pollIntervalMs?: number;
  onProgress?: (percent: number, messageAr: string, messageEn: string) => void;
}): Promise<ActivitySpawnResult> {
  const {
    command,
    args,
    outDir,
    env,
    signal,
    sourceLabel,
    stallTimeoutMs = APKEEP_STALL_TIMEOUT_MS,
    maxDurationMs = APKEEP_MAX_DURATION_MS,
    pollIntervalMs = 1000,
    onProgress,
  } = params;

  return new Promise<ActivitySpawnResult>((resolve) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let lastBytes = getDirectoryBytesRecursive(outDir);
    const startedAt = Date.now();
    let lastGrowthAt = startedAt;
    let expectedTotalBytes: number | null = null;
    let reportedPercent: number | null = null;

    const finish = (res: ActivitySpawnResult) => {
      if (settled) return;
      settled = true;
      clearInterval(pollTimer);
      clearTimeout(maxTimer);
      signal.removeEventListener('abort', onParentAbort);
      resolve(res);
    };

    const killChild = () => {
      try {
        child.kill('SIGTERM');
        setTimeout(() => {
          if (!child.killed) {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore kill errors
            }
          }
        }, 1500).unref();
      } catch {
        // ignore kill errors
      }
    };

    const onParentAbort = () => {
      killChild();
      finish({
        ok: false,
        timedOut: true,
        error: `${sourceLabel}: aborted by pipeline signal`,
      });
    };

    if (signal.aborted) {
      killChild();
      finish({ ok: false, timedOut: true, error: `${sourceLabel}: aborted before start` });
      return;
    }
    signal.addEventListener('abort', onParentAbort, { once: true });

    const maxTimer = setTimeout(() => {
      killChild();
      finish({
        ok: false,
        timedOut: true,
        maxTimedOut: true,
        error: `${sourceLabel}: exceeded max duration limit (${Math.round(maxDurationMs / 60_000)}m)`,
      });
    }, maxDurationMs);

    const inspectChunk = (chunkText: string) => {
      const total = parseReportedTotalBytes(chunkText);
      if (total) expectedTotalBytes = total;
      const pct = parseReportedPercent(chunkText);
      if (pct !== null) reportedPercent = pct;
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stdout = (stdout + text).slice(-16_384);
      inspectChunk(text);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr = (stderr + text).slice(-16_384);
      inspectChunk(text);
    });

    const pollTimer = setInterval(() => {
      const currentBytes = getDirectoryBytesRecursive(outDir);
      const now = Date.now();

      if (currentBytes > lastBytes) {
        lastBytes = currentBytes;
        lastGrowthAt = now;
      }

      if (onProgress && currentBytes > 0) {
        const pct = computeBytesProgressPercent({
          downloadedBytes: currentBytes,
          expectedTotalBytes,
          reportedPercent,
        });
        const mbStr = (currentBytes / (1024 * 1024)).toFixed(2);
        const totalStr =
          expectedTotalBytes && expectedTotalBytes > 0
            ? ` / ${(expectedTotalBytes / (1024 * 1024)).toFixed(2)} MB`
            : '';
        onProgress(
          pct,
          `جاري التحميل عبر ${sourceLabel} (${mbStr}${totalStr} MB)...`,
          `Downloading via ${sourceLabel} (${mbStr}${totalStr} MB)...`,
        );
      }

      if (now - lastGrowthAt >= stallTimeoutMs) {
        killChild();
        finish({
          ok: false,
          timedOut: true,
          stallTimedOut: true,
          error: `Stalled: downloaded file size did not increase for ${Math.round(stallTimeoutMs / 1000)}s`,
        });
      }
    }, pollIntervalMs);

    child.on('error', (err) => {
      finish({
        ok: false,
        error: summarizeSingleLineError(err.message || String(err)),
      });
    });

    child.on('close', (code) => {
      if (code === 0) {
        finish({ ok: true, stdout });
      } else {
        const detail = stderr.trim() || stdout.trim() || `Exited with code ${code}`;
        finish({
          ok: false,
          error: summarizeSingleLineError(detail),
        });
      }
    });
  });
}
