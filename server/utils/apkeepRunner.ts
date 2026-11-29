import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { summarizeSingleLineError } from './bundler.ts';
import { getMaxFileMb, getMaxPackageBytes } from './storageConfig.ts';
import type { ProgressByteMetrics } from '../providers/types.ts';

const execFileAsync = promisify(execFile);

export const APKEEP_STALL_TIMEOUT_MS = 60_000; // Fail if output size does not grow for 60s
export const APKEEP_MAX_DURATION_MS = 8 * 60_000; // Base cap 8 minutes for 300MB

export function getApkeepMaxDurationMs(): number {
  const scaled = Math.round((getMaxFileMb() / 300) * 8 * 60_000);
  return Math.min(60 * 60_000, Math.max(APKEEP_MAX_DURATION_MS, scaled));
}

export async function hasApkeepBinary(): Promise<boolean> {
  try {
    await execFileAsync('which', ['apkeep'], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export interface OutputFileInfo {
  name: string;
  fullPath: string;
  sizeBytes: number;
}

export function listDirectoryFilesWithSizes(dir: string, baseDir = dir): OutputFileInfo[] {
  if (!fs.existsSync(dir)) return [];
  const results: OutputFileInfo[] = [];
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...listDirectoryFilesWithSizes(fullPath, baseDir));
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          results.push({
            name: path.relative(baseDir, fullPath) || entry.name,
            fullPath,
            sizeBytes: stat.size,
          });
        } catch {
          // ignore racing file removal
        }
      }
    }
  } catch {
    // ignore transient directory read error
  }
  return results;
}

export function formatOutputFilesSummary(files: Array<{ name: string; sizeBytes: number }>): string {
  if (files.length === 0) return 'none';
  return files
    .map((f) => `${f.name} (${(f.sizeBytes / (1024 * 1024)).toFixed(2)} MB / ${f.sizeBytes} B)`)
    .join(', ');
}

export function formatSanitizedCommand(command: string, args: string[]): string {
  const secretFlags = new Set(['-t', '--token', '-e', '--email', '-p', '--password', '--aas-token']);
  const sanitized: string[] = [];
  let redactNext = false;

  for (const arg of args) {
    if (redactNext) {
      sanitized.push('[REDACTED]');
      redactNext = false;
      continue;
    }

    const lower = arg.toLowerCase();
    if (secretFlags.has(lower)) {
      sanitized.push(arg);
      redactNext = true;
      continue;
    }

    if (
      lower.startsWith('--token=') ||
      lower.startsWith('--email=') ||
      lower.startsWith('--password=') ||
      lower.startsWith('--aas-token=')
    ) {
      const eqIdx = arg.indexOf('=');
      sanitized.push(`${arg.slice(0, eqIdx + 1)}[REDACTED]`);
      continue;
    }

    let cleaned = arg
      .replace(/aas_et\/[A-Za-z0-9._-]+/g, '[REDACTED]')
      .replace(/(token|password|aas_token|email)=([^\s,;]+)/gi, '$1=[REDACTED]');
    if (/[\s;]/.test(cleaned)) {
      cleaned = `'${cleaned}'`;
    }
    sanitized.push(cleaned);
  }

  return `${command} ${sanitized.join(' ')}`.trim();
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

/**
 * Returns ONLY real percentage computed from actual downloaded bytes / expectedTotalBytes
 * (or upstream reported percentage). Never invents an estimated curve.
 */
export function computeBytesProgressPercent(params: {
  downloadedBytes: number;
  expectedTotalBytes: number | null;
  reportedPercent: number | null;
}): number {
  const { downloadedBytes, expectedTotalBytes, reportedPercent } = params;
  if (expectedTotalBytes && expectedTotalBytes > 0 && downloadedBytes > 0) {
    return Math.max(0, Math.min(100, Math.round((downloadedBytes / expectedTotalBytes) * 100)));
  }
  if (reportedPercent !== null) {
    return Math.max(0, Math.min(100, Math.round(reportedPercent)));
  }
  return 0;
}

export interface ActivitySpawnResult {
  ok: boolean;
  exitCode: number | null;
  sanitizedCommand: string;
  outputFiles: Array<{ name: string; sizeBytes: number }>;
  stdout?: string;
  error?: string;
  timedOut?: boolean;
  stallTimedOut?: boolean;
  maxTimedOut?: boolean;
  fileTooLarge?: boolean;
  sizeBytes?: number;
}

/**
 * Spawns `command` and enforces:
 * 1) Hard 300MB file size cap (`maxBytes`), aborting immediately if exceeded
 * 2) Activity-based stall timeout if size in `outDir` does not grow for `stallTimeoutMs` (default 60s)
 * 3) Max duration cap `maxDurationMs` (default 8m)
 * 4) Real downloaded byte progress reporting without fake percentage estimation.
 */
export async function runCommandWithActivityTimeout(params: {
  command: string;
  args: string[];
  outDir: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  sourceLabel: string;
  maxBytes?: number;
  stallTimeoutMs?: number;
  maxDurationMs?: number;
  pollIntervalMs?: number;
  onProgress?: (
    percent: number,
    messageAr: string,
    messageEn: string,
    metrics?: ProgressByteMetrics,
  ) => void;
}): Promise<ActivitySpawnResult> {
  const {
    command,
    args,
    outDir,
    env,
    signal,
    sourceLabel,
    maxBytes = getMaxPackageBytes(),
    stallTimeoutMs = APKEEP_STALL_TIMEOUT_MS,
    maxDurationMs = getApkeepMaxDurationMs(),
    pollIntervalMs = 1000,
    onProgress,
  } = params;

  const sanitizedCommand = formatSanitizedCommand(command, args);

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
    const byteSamples: Array<{ t: number; bytes: number }> = [{ t: startedAt, bytes: lastBytes }];

    const finish = (res: Omit<ActivitySpawnResult, 'sanitizedCommand' | 'outputFiles'>) => {
      if (settled) return;
      settled = true;
      clearInterval(pollTimer);
      clearTimeout(maxTimer);
      signal.removeEventListener('abort', onParentAbort);
      const outputFiles = listDirectoryFilesWithSizes(outDir).map(({ name, sizeBytes }) => ({
        name,
        sizeBytes,
      }));
      resolve({
        ...res,
        sanitizedCommand,
        outputFiles,
      });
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

    const rejectTooLarge = (observedBytes: number) => {
      killChild();
      const mb = (observedBytes / (1024 * 1024)).toFixed(1);
      const limitMb = Math.round(maxBytes / (1024 * 1024));
      finish({
        ok: false,
        exitCode: null,
        fileTooLarge: true,
        sizeBytes: observedBytes,
        error: `${sourceLabel}: file size (${mb} MB) exceeds maximum allowed limit (${limitMb} MB).`,
      });
    };

    const onParentAbort = () => {
      killChild();
      finish({
        ok: false,
        exitCode: null,
        timedOut: true,
        error: `${sourceLabel}: aborted by pipeline signal`,
      });
    };

    if (signal.aborted) {
      killChild();
      finish({
        ok: false,
        exitCode: null,
        timedOut: true,
        error: `${sourceLabel}: aborted before start`,
      });
      return;
    }
    signal.addEventListener('abort', onParentAbort, { once: true });

    const maxTimer = setTimeout(() => {
      killChild();
      finish({
        ok: false,
        exitCode: null,
        timedOut: true,
        maxTimedOut: true,
        error: `${sourceLabel}: exceeded max duration limit (${Math.round(maxDurationMs / 60_000)}m)`,
      });
    }, maxDurationMs);

    const inspectChunk = (chunkText: string) => {
      const total = parseReportedTotalBytes(chunkText);
      if (total) {
        expectedTotalBytes = total;
        if (total > maxBytes) {
          rejectTooLarge(total);
          return;
        }
      }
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

      if (currentBytes > maxBytes) {
        rejectTooLarge(currentBytes);
        return;
      }

      if (currentBytes > lastBytes) {
        lastBytes = currentBytes;
        lastGrowthAt = now;
      }

      byteSamples.push({ t: now, bytes: currentBytes });
      while (byteSamples.length > 2 && now - byteSamples[0].t > 4000) {
        byteSamples.shift();
      }
      const oldest = byteSamples[0];
      const dtSec = (now - oldest.t) / 1000;
      const speedBytesPerSec =
        dtSec >= 0.5 ? Math.max(0, Math.round((currentBytes - oldest.bytes) / dtSec)) : 0;

      if (onProgress) {
        const pct = computeBytesProgressPercent({
          downloadedBytes: currentBytes,
          expectedTotalBytes,
          reportedPercent,
        });
        const mbStr = (currentBytes / (1024 * 1024)).toFixed(2);
        const totalStr =
          expectedTotalBytes && expectedTotalBytes > 0
            ? ` / ${(expectedTotalBytes / (1024 * 1024)).toFixed(2)} MB`
            : ' MB';
        onProgress(
          pct,
          `جلب عبر ${sourceLabel} (${mbStr}${totalStr})...`,
          `Fetching via ${sourceLabel} (${mbStr}${totalStr})...`,
          {
            downloadedBytes: currentBytes,
            totalBytes: expectedTotalBytes,
            speedBytesPerSec,
          },
        );
      }

      if (now - lastGrowthAt >= stallTimeoutMs) {
        killChild();
        finish({
          ok: false,
          exitCode: null,
          timedOut: true,
          stallTimedOut: true,
          error: `Stalled: downloaded file size did not increase for ${Math.round(stallTimeoutMs / 1000)}s`,
        });
      }
    }, pollIntervalMs);

    child.on('error', (err) => {
      finish({
        ok: false,
        exitCode: null,
        error: summarizeSingleLineError(err.message || String(err)),
      });
    });

    child.on('close', (code) => {
      const finalBytes = getDirectoryBytesRecursive(outDir);
      if (finalBytes > maxBytes) {
        rejectTooLarge(finalBytes);
        return;
      }
      if (code === 0) {
        finish({ ok: true, exitCode: 0, stdout, sizeBytes: finalBytes });
      } else {
        const detail = stderr.trim() || stdout.trim() || `Exited with code ${code}`;
        finish({
          ok: false,
          exitCode: code,
          error: summarizeSingleLineError(detail),
        });
      }
    });
  });
}
