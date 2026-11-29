import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import type { ArchType } from '../../shared/types.ts';
import {
  evaluateArchiveArchitecture,
  finalizeDownloadedArtifacts,
  summarizeSingleLineError,
  type BundledOutput,
} from '../utils/bundler.ts';
import {
  APKEEP_STALL_TIMEOUT_MS,
  formatOutputFilesSummary,
  formatSanitizedCommand,
  getApkeepMaxDurationMs,
  hasApkeepBinary,
  listDirectoryFilesWithSizes,
  runCommandWithActivityTimeout,
  type ActivitySpawnResult,
} from '../utils/apkeepRunner.ts';
import { checkFdroidPackageExists } from '../utils/fdroid.ts';
import { saveLastRejectedFile } from '../utils/rejectedFile.ts';
import { appendLog } from '../utils/store.ts';
import { FileTooLargeError } from '../utils/streaming.ts';
import { createProxyDispatcher } from '../utils/validation.ts';

const execFileAsync = promisify(execFile);

function extractVersionFromApkeepOutput(stdout: string, outDir: string, packageId: string): string | null {
  try {
    if (fs.existsSync(outDir)) {
      const files = fs.readdirSync(outDir);
      for (const f of files) {
        const atMatch = f.match(/@([0-9][a-zA-Z0-9._-]{0,20})\.(?:apk|xapk|apks)$/i);
        if (atMatch?.[1]) return atMatch[1];
      }
    }
  } catch {
    // ignore dir read errors
  }

  if (stdout) {
    const escapedPkg = packageId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pkgVerMatch = stdout.match(new RegExp(`${escapedPkg}[\\s@/:-]+v?(\\d+\\.\\d+(?:\\.\\d+){0,3}[^\\s,;)]*)`, 'i'));
    if (pkgVerMatch?.[1]) return pkgVerMatch[1];

    const genericVerMatch = stdout.match(/(?:version|ver)\s*[:=]\s*v?(\d+\.\d+(?:\.\d+){0,3}[^\s,;)]*)/i);
    if (genericVerMatch?.[1]) return genericVerMatch[1];
  }

  return null;
}

function parseListedVersions(stdout: string): string[] {
  const seen = new Set<string>();
  const versions: string[] = [];
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (!line || /versions?\s+available/i.test(line) || /^[|-]+$/.test(line)) continue;
    const cleaned = line.replace(/^[|•*\-\s]+/, '').trim();
    const verMatch = cleaned.match(/^v?(\d+(?:\.\d+)+[a-zA-Z0-9._-]*)/);
    if (verMatch?.[1] && !seen.has(verMatch[1])) {
      seen.add(verMatch[1]);
      versions.push(verMatch[1]);
    }
  }
  return versions;
}

/**
 * Lists available versions via `apkeep -l -a PACKAGE -d apk-pure -o arch=ARCH` without `acknowledge_dangers`.
 */
export async function listApkeepVersions(
  packageId: string,
  arch?: ArchType,
  proxyUrl?: string,
): Promise<{ ok: boolean; versions: string[]; sanitizedCommand: string; exitCode: number | null; error?: string }> {
  const args = ['-l', '-a', packageId, '-d', 'apk-pure'];
  if (arch) {
    args.push('-o', `arch=${arch}`);
  }
  const sanitizedCommand = formatSanitizedCommand('apkeep', args);

  const installed = await hasApkeepBinary();
  if (!installed) {
    return {
      ok: false,
      versions: [],
      sanitizedCommand,
      exitCode: null,
      error: 'apkeep binary is not installed.',
    };
  }

  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  if (proxyUrl) {
    childEnv.HTTP_PROXY = proxyUrl;
    childEnv.HTTPS_PROXY = proxyUrl;
  }

  try {
    const { stdout } = await execFileAsync('apkeep', args, {
      env: childEnv,
      timeout: 30_000,
      maxBuffer: 1024 * 1024 * 2,
    });
    const versions = parseListedVersions(stdout);
    return { ok: true, versions, sanitizedCommand, exitCode: 0 };
  } catch (err) {
    const execErr = err as { code?: number | string; stderr?: string; stdout?: string; message?: string };
    const detail = execErr.stderr?.trim() || execErr.stdout?.trim() || execErr.message || String(err);
    return {
      ok: false,
      versions: [],
      sanitizedCommand,
      exitCode: typeof execErr.code === 'number' ? execErr.code : null,
      error: summarizeSingleLineError(detail),
    };
  }
}

function logApkeepAttempt(params: {
  level: 'info' | 'warn' | 'error';
  source: string;
  packageId: string;
  sanitizedCommand: string;
  exitCode: number | null;
  requestedArch: ArchType;
  archOption: string;
  versionLabel: string;
  outputFiles: Array<{ name: string; sizeBytes: number }>;
  libArchs: string[];
  resultText: string;
}): void {
  appendLog({
    level: params.level,
    source: params.source,
    packageId: params.packageId,
    message: [
      `Cmd: ${params.sanitizedCommand}`,
      `ExitCode: ${params.exitCode ?? 'null'} | RequestedArch: ${params.requestedArch} | OptionArch: ${params.archOption} | Version: ${params.versionLabel}`,
      `Files: ${formatOutputFilesSummary(params.outputFiles)}`,
      `LibArchs: [${params.libArchs.length > 0 ? params.libArchs.join(', ') : 'none (no lib/)'}]`,
      `Result: ${params.resultText}`,
    ].join('\n'),
  });
}

async function runApkeepAttempt(params: {
  source: 'apk-pure' | 'f-droid';
  ctx: ProviderDownloadContext;
  outDir: string;
  childEnv: NodeJS.ProcessEnv;
  packageSpec?: string;
  archOption?: string;
}): Promise<ActivitySpawnResult> {
  const { source, ctx, outDir, childEnv, packageSpec, archOption } = params;
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const targetPkg = packageSpec || ctx.packageId;
  const targetArchOpt = archOption || ctx.arch;

  const args = ['-a', targetPkg, '-d', source];
  if (source === 'apk-pure') {
    args.push('-o', `acknowledge_dangers=true,arch=${targetArchOpt}`);
  }
  args.push(outDir);

  return runCommandWithActivityTimeout({
    command: 'apkeep',
    args,
    outDir,
    env: childEnv,
    signal: ctx.signal,
    sourceLabel: `apkeep (${source})`,
    stallTimeoutMs: APKEEP_STALL_TIMEOUT_MS,
    maxDurationMs: source === 'apk-pure' ? getApkeepMaxDurationMs() : 60_000,
    onProgress: ctx.onProgress,
  });
}

interface EvaluatedAttemptOutcome {
  status: 'exact_accepted' | 'arm_fallback' | 'rejected' | 'too_large';
  result?: ProviderDownloadResult;
  bundled?: BundledOutput;
  foundAbis: string[];
  hasAnyArm: boolean;
  rejectionReason?: string;
}

async function inspectAndEvaluateAttempt(params: {
  ctx: ProviderDownloadContext;
  source: 'apk-pure' | 'f-droid';
  outDir: string;
  attempt: ActivitySpawnResult;
  archOption: string;
  versionLabel: string;
}): Promise<EvaluatedAttemptOutcome> {
  const { ctx, source, outDir, attempt, archOption, versionLabel } = params;
  const reportedVersion = extractVersionFromApkeepOutput(
    attempt.stdout || '',
    outDir,
    ctx.packageId,
  );

  let bundled: BundledOutput | null = null;
  try {
    bundled = await finalizeDownloadedArtifacts({
      packageId: ctx.packageId,
      appTitle: ctx.appTitle,
      workDir: outDir,
      preferredFormat: ctx.preferredFormat,
      reportedVersion,
    });
  } catch (err) {
    if (err instanceof FileTooLargeError) {
      logApkeepAttempt({
        level: 'warn',
        source: `provider:apkeep:${source}`,
        packageId: ctx.packageId,
        sanitizedCommand: attempt.sanitizedCommand,
        exitCode: attempt.exitCode,
        requestedArch: ctx.arch,
        archOption,
        versionLabel: reportedVersion || versionLabel,
        outputFiles: attempt.outputFiles,
        libArchs: [],
        resultText: `REJECTED — ${err.message}`,
      });
      return {
        status: 'too_large',
        foundAbis: [],
        hasAnyArm: false,
        rejectionReason: err.message,
      };
    }
    throw err;
  }

  if (!bundled) {
    const anyFile = listDirectoryFilesWithSizes(outDir)[0];
    if (anyFile) {
      await saveLastRejectedFile({
        sourceFilePath: anyFile.fullPath,
        filename: anyFile.name,
        packageId: ctx.packageId,
        reason: 'Output directory contained no valid .apk/.xapk/.apks artifact',
        source: `apkeep:${source}`,
      });
    }
    const reason = 'exitCode=0 but no .apk/.xapk/.apks artifact found in output directory';
    logApkeepAttempt({
      level: 'warn',
      source: `provider:apkeep:${source}`,
      packageId: ctx.packageId,
      sanitizedCommand: attempt.sanitizedCommand,
      exitCode: attempt.exitCode,
      requestedArch: ctx.arch,
      archOption,
      versionLabel: reportedVersion || versionLabel,
      outputFiles: attempt.outputFiles,
      libArchs: [],
      resultText: `REJECTED — ${reason}`,
    });
    return { status: 'rejected', foundAbis: [], hasAnyArm: false, rejectionReason: reason };
  }

  const effectiveVersion = bundled.versionName || reportedVersion || versionLabel;

  // Reject 0-byte files
  if (bundled.sizeBytes === 0) {
    const reason = 'Zero-byte empty file (sizeBytes === 0)';
    await saveLastRejectedFile({
      sourceFilePath: bundled.filePath,
      filename: bundled.filename,
      packageId: ctx.packageId,
      reason,
      source: `apkeep:${source}`,
      libArchs: bundled.libArchs,
    });
    logApkeepAttempt({
      level: 'warn',
      source: `provider:apkeep:${source}`,
      packageId: ctx.packageId,
      sanitizedCommand: attempt.sanitizedCommand,
      exitCode: attempt.exitCode,
      requestedArch: ctx.arch,
      archOption,
      versionLabel: effectiveVersion,
      outputFiles: attempt.outputFiles,
      libArchs: bundled.libArchs,
      resultText: `REJECTED — ${reason}`,
    });
    return { status: 'rejected', foundAbis: bundled.libArchs, hasAnyArm: false, rejectionReason: reason };
  }

  // Reject corrupt / unreadable ZIP
  if (!bundled.isValidZip) {
    const reason = `Corrupt or unreadable ZIP/APK file (${bundled.zipError || 'invalid archive'})`;
    await saveLastRejectedFile({
      sourceFilePath: bundled.filePath,
      filename: bundled.filename,
      packageId: ctx.packageId,
      reason,
      source: `apkeep:${source}`,
      libArchs: bundled.libArchs,
    });
    logApkeepAttempt({
      level: 'warn',
      source: `provider:apkeep:${source}`,
      packageId: ctx.packageId,
      sanitizedCommand: attempt.sanitizedCommand,
      exitCode: attempt.exitCode,
      requestedArch: ctx.arch,
      archOption,
      versionLabel: effectiveVersion,
      outputFiles: attempt.outputFiles,
      libArchs: bundled.libArchs,
      resultText: `REJECTED — ${reason}`,
    });
    return { status: 'rejected', foundAbis: bundled.libArchs, hasAnyArm: false, rejectionReason: reason };
  }

  // Reject package mismatch
  if (
    !bundled.filePackageName ||
    bundled.filePackageName.toLowerCase() !== ctx.packageId.toLowerCase()
  ) {
    const reason = `Package name mismatch: expected "${ctx.packageId}", got "${bundled.filePackageName || 'unknown'}"`;
    await saveLastRejectedFile({
      sourceFilePath: bundled.filePath,
      filename: bundled.filename,
      packageId: ctx.packageId,
      reason,
      source: `apkeep:${source}`,
      libArchs: bundled.libArchs,
    });
    logApkeepAttempt({
      level: 'warn',
      source: `provider:apkeep:${source}`,
      packageId: ctx.packageId,
      sanitizedCommand: attempt.sanitizedCommand,
      exitCode: attempt.exitCode,
      requestedArch: ctx.arch,
      archOption,
      versionLabel: effectiveVersion,
      outputFiles: attempt.outputFiles,
      libArchs: bundled.libArchs,
      resultText: `REJECTED — ${reason}`,
    });
    return { status: 'rejected', foundAbis: bundled.libArchs, hasAnyArm: false, rejectionReason: reason };
  }

  const archEval = await evaluateArchiveArchitecture(bundled.filePath, ctx.arch);

  if (!archEval.isValidZip || !archEval.hasAnyArm) {
    const reason =
      archEval.reason ||
      `No ARM architecture in lib/: found [${archEval.foundAbis.join(', ')}]`;
    await saveLastRejectedFile({
      sourceFilePath: bundled.filePath,
      filename: bundled.filename,
      packageId: ctx.packageId,
      reason,
      source: `apkeep:${source}`,
      libArchs: archEval.foundAbis,
    });
    logApkeepAttempt({
      level: 'warn',
      source: `provider:apkeep:${source}`,
      packageId: ctx.packageId,
      sanitizedCommand: attempt.sanitizedCommand,
      exitCode: attempt.exitCode,
      requestedArch: ctx.arch,
      archOption,
      versionLabel: effectiveVersion,
      outputFiles: attempt.outputFiles,
      libArchs: archEval.foundAbis,
      resultText: `REJECTED (no ARM arch) — ${reason}`,
    });
    return {
      status: 'rejected',
      foundAbis: archEval.foundAbis,
      hasAnyArm: false,
      rejectionReason: reason,
    };
  }

  const isArm64OnlyForArmv7 =
    ctx.arch === 'armeabi-v7a' && !archEval.exactMatch && archEval.foundAbis.includes('arm64-v8a');

  const resolvedActualArch: ArchType = archEval.exactMatch
    ? ctx.arch
    : archEval.foundAbis.includes('arm64-v8a')
      ? 'arm64-v8a'
      : 'armeabi-v7a';

  const resultPayload: ProviderDownloadResult = {
    success: true,
    filePath: bundled.filePath,
    filename: bundled.filename,
    format: bundled.format,
    sourceUsed: source,
    versionName: bundled.versionName,
    actualArch: resolvedActualArch,
    isSplitArchive: bundled.isSplitArchive,
    fallbackToArmv7: false,
    archWarningAr: archEval.archWarningAr,
    archWarningEn: archEval.archWarningEn,
    includesObb: bundled.includesObb,
    splitCount: bundled.splitCount,
  };

  // Accept immediately if:
  // (1) lib/ contains requested arch, OR (2) no lib/ exists at all, OR
  // (3) armeabi-v7a was requested and file has arm64-v8a (accept with 64-bit warning).
  if (archEval.exactMatch || archEval.noNativeLib || isArm64OnlyForArmv7) {
    logApkeepAttempt({
      level: archEval.archWarningAr ? 'warn' : 'info',
      source: `provider:apkeep:${source}`,
      packageId: ctx.packageId,
      sanitizedCommand: attempt.sanitizedCommand,
      exitCode: attempt.exitCode,
      requestedArch: ctx.arch,
      archOption,
      versionLabel: effectiveVersion,
      outputFiles: attempt.outputFiles,
      libArchs: archEval.foundAbis,
      resultText: archEval.archWarningEn
        ? `ACCEPTED (${archEval.archWarningEn})`
        : archEval.noNativeLib
          ? 'ACCEPTED (no lib/ directory — architecture-independent)'
          : `ACCEPTED (exact match ${ctx.arch})`,
    });
    return {
      status: 'exact_accepted',
      result: resultPayload,
      bundled,
      foundAbis: archEval.foundAbis,
      hasAnyArm: true,
    };
  }

  // Otherwise: e.g. requested arm64-v8a but file only contains armeabi-v7a/armeabi (has ARM!).
  // Return arm_fallback so apk-pure can retry (a) -> (b) -> (c) for exact arm64-v8a first,
  // and deliver this ARM file with warning if no exact match exists.
  logApkeepAttempt({
    level: 'warn',
    source: `provider:apkeep:${source}`,
    packageId: ctx.packageId,
    sanitizedCommand: attempt.sanitizedCommand,
    exitCode: attempt.exitCode,
    requestedArch: ctx.arch,
    archOption,
    versionLabel: effectiveVersion,
    outputFiles: attempt.outputFiles,
    libArchs: archEval.foundAbis,
    resultText: `ARM FALLBACK CANDIDATE — requested ${ctx.arch}, found [${archEval.foundAbis.join(', ')}]; retrying broader arch/older versions for exact match`,
  });

  return {
    status: 'arm_fallback',
    result: resultPayload,
    bundled,
    foundAbis: archEval.foundAbis,
    hasAnyArm: true,
  };
}

export const apkeepProvider: ApkProvider = {
  id: 'apkeep',
  name: 'apkeep',

  async checkAvailable(): Promise<boolean> {
    return hasApkeepBinary();
  },

  async download(ctx: ProviderDownloadContext): Promise<ProviderDownloadResult> {
    const installed = await hasApkeepBinary();
    if (!installed) {
      return {
        success: false,
        error: 'Binary "apkeep" is not installed in this runtime (installed inside Docker image).',
      };
    }

    const sourcesToTry: Array<'apk-pure' | 'f-droid'> = ['apk-pure', 'f-droid'];
    const dispatcher = createProxyDispatcher(ctx.proxyUrl);

    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    if (ctx.proxyUrl) {
      childEnv.HTTP_PROXY = ctx.proxyUrl;
      childEnv.HTTPS_PROXY = ctx.proxyUrl;
    }

    const subErrors: string[] = [];
    let onlyNonArmAbis: string[] = [];

    for (let i = 0; i < sourcesToTry.length; i += 1) {
      if (ctx.signal.aborted) {
        subErrors.push('Aborted by pipeline timeout');
        break;
      }

      const source = sourcesToTry[i];

      if (source === 'f-droid') {
        ctx.onProgress(
          0,
          'جاري التحقق من وجود الحزمة في فهرس F-Droid...',
          'Checking F-Droid index via HEAD request...',
          { downloadedBytes: 0, totalBytes: null },
        );
        const fdroidHead = await checkFdroidPackageExists(ctx.packageId, dispatcher, ctx.signal);
        if (!fdroidHead.exists) {
          subErrors.push(
            `f-droid: skipped (${fdroidHead.error || `HTTP ${fdroidHead.status}`} — not in F-Droid index)`,
          );
          continue;
        }
      }

      const sourceDir = path.join(ctx.workDir, source);

      if (source === 'f-droid') {
        ctx.onProgress(
          0,
          'جلب عبر apkeep (f-droid)...',
          'Fetching via apkeep (f-droid)...',
          { downloadedBytes: 0, totalBytes: null },
        );

        let attempt = await runApkeepAttempt({ source, ctx, outDir: sourceDir, childEnv });
        if (attempt.fileTooLarge) {
          fs.rmSync(sourceDir, { recursive: true, force: true });
          return { success: false, fileTooLarge: true, error: attempt.error };
        }

        if (
          !attempt.ok &&
          !attempt.timedOut &&
          !ctx.signal.aborted &&
          /could not be extracted/i.test(attempt.error || '')
        ) {
          logApkeepAttempt({
            level: 'warn',
            source: 'provider:apkeep:f-droid',
            packageId: ctx.packageId,
            sanitizedCommand: attempt.sanitizedCommand,
            exitCode: attempt.exitCode,
            requestedArch: ctx.arch,
            archOption: 'default',
            versionLabel: 'latest',
            outputFiles: attempt.outputFiles,
            libArchs: [],
            resultText: `FAILED (${attempt.error}) — retrying once`,
          });
          attempt = await runApkeepAttempt({ source, ctx, outDir: sourceDir, childEnv });
          if (attempt.fileTooLarge) {
            fs.rmSync(sourceDir, { recursive: true, force: true });
            return { success: false, fileTooLarge: true, error: attempt.error };
          }
        }

        if (!attempt.ok) {
          logApkeepAttempt({
            level: 'warn',
            source: 'provider:apkeep:f-droid',
            packageId: ctx.packageId,
            sanitizedCommand: attempt.sanitizedCommand,
            exitCode: attempt.exitCode,
            requestedArch: ctx.arch,
            archOption: 'default',
            versionLabel: 'latest',
            outputFiles: attempt.outputFiles,
            libArchs: [],
            resultText: `FAILED — ${attempt.error || 'apkeep failed'}`,
          });
          fs.rmSync(sourceDir, { recursive: true, force: true });
          subErrors.push(`f-droid: ${attempt.error}`);
          continue;
        }

        const evalRes = await inspectAndEvaluateAttempt({
          ctx,
          source: 'f-droid',
          outDir: sourceDir,
          attempt,
          archOption: 'default',
          versionLabel: 'latest',
        });

        if (evalRes.status === 'too_large') {
          fs.rmSync(sourceDir, { recursive: true, force: true });
          return { success: false, fileTooLarge: true, error: evalRes.rejectionReason };
        }
        if ((evalRes.status === 'exact_accepted' || evalRes.status === 'arm_fallback') && evalRes.result) {
          return evalRes.result;
        }
        if (evalRes.foundAbis.length > 0 && !evalRes.hasAnyArm) {
          onlyNonArmAbis = evalRes.foundAbis;
        }
        fs.rmSync(sourceDir, { recursive: true, force: true });
        subErrors.push(`f-droid: ${evalRes.rejectionReason}`);
        continue;
      }

      // --- source === 'apk-pure' ---
      // Track best ARM-fallback attempt spec in case (a)->(b)->(c) exhausts exact options
      let lastArmFallbackSpec: { packageSpec: string; archOption: string } | null = null;
      let lastSeenVersion: string | null = null;

      // Attempt 0 (requested arch), Retry (a) ARM list, Retry (b) Full default list
      const archRetryPlan: Array<{ label: string; archOption: string; isRetry: boolean }> = [
        { label: 'initial', archOption: ctx.arch, isRetry: false },
        { label: 'retry-a (ARM list)', archOption: 'arm64-v8a;armeabi-v7a;armeabi', isRetry: true },
        {
          label: 'retry-b (full arch list)',
          archOption: 'arm64-v8a;armeabi-v7a;armeabi;x86;x86_64',
          isRetry: true,
        },
      ];

      let shouldTryOlderVersions = false;

      for (const step of archRetryPlan) {
        if (ctx.signal.aborted) break;

        if (step.isRetry) {
          // Delete previous file before each retry
          fs.rmSync(sourceDir, { recursive: true, force: true });
        }

        ctx.onProgress(
          0,
          step.isRetry
            ? `إعادة محاولة apk-pure (${step.archOption})...`
            : 'جلب عبر apkeep (apk-pure)...',
          step.isRetry
            ? `Retrying apk-pure (${step.archOption})...`
            : 'Fetching via apkeep (apk-pure)...',
          { downloadedBytes: 0, totalBytes: null },
        );

        const attempt = await runApkeepAttempt({
          source: 'apk-pure',
          ctx,
          outDir: sourceDir,
          childEnv,
          packageSpec: ctx.packageId,
          archOption: step.archOption,
        });

        if (attempt.fileTooLarge) {
          fs.rmSync(sourceDir, { recursive: true, force: true });
          return { success: false, fileTooLarge: true, error: attempt.error };
        }

        if (!attempt.ok) {
          const errText = attempt.error || 'apkeep failed';
          logApkeepAttempt({
            level: 'warn',
            source: 'provider:apkeep:apk-pure',
            packageId: ctx.packageId,
            sanitizedCommand: attempt.sanitizedCommand,
            exitCode: attempt.exitCode,
            requestedArch: ctx.arch,
            archOption: step.archOption,
            versionLabel: 'latest',
            outputFiles: attempt.outputFiles,
            libArchs: [],
            resultText: `FAILED (${step.label}) — ${errText}`,
          });
          fs.rmSync(sourceDir, { recursive: true, force: true });
          subErrors.push(`apk-pure [${step.label}]: ${errText}`);

          if (attempt.timedOut || attempt.stallTimedOut) {
            if (attempt.stallTimedOut) {
              ctx.onProgress(
                0,
                `توقّف المصدر (apk-pure) عن الإرسال لمدة 60 ثانية — جاري الانتقال للمصدر التالي...`,
                `Source (apk-pure) stalled for 60s — switching to next source...`,
                { downloadedBytes: 0, totalBytes: null, speedBytesPerSec: 0 },
              );
            }
            shouldTryOlderVersions = false;
            break;
          }

          // If initial attempt itself failed (e.g. 404/no download for arch=ARCH), still try older versions / next steps
          shouldTryOlderVersions = true;
          continue;
        }

        // exitCode === 0! Evaluate output files in sourceDir
        const evalRes = await inspectAndEvaluateAttempt({
          ctx,
          source: 'apk-pure',
          outDir: sourceDir,
          attempt,
          archOption: step.archOption,
          versionLabel: 'latest',
        });

        if (evalRes.status === 'too_large') {
          fs.rmSync(sourceDir, { recursive: true, force: true });
          return { success: false, fileTooLarge: true, error: evalRes.rejectionReason };
        }

        if (evalRes.status === 'exact_accepted' && evalRes.result) {
          return evalRes.result;
        }

        if (evalRes.bundled?.versionName) {
          lastSeenVersion = evalRes.bundled.versionName;
        }

        if (evalRes.status === 'arm_fallback') {
          lastArmFallbackSpec = {
            packageSpec: ctx.packageId,
            archOption: step.archOption,
          };
          shouldTryOlderVersions = true;
          continue;
        }

        // Rejected (corrupt / 0-byte / pkg mismatch / no ARM arch)
        if (evalRes.foundAbis.length > 0 && !evalRes.hasAnyArm) {
          onlyNonArmAbis = evalRes.foundAbis;
          shouldTryOlderVersions = true;
          continue;
        }

        // Corrupt / package mismatch — stop arch retries on this version, try older versions or next source
        subErrors.push(`apk-pure [${step.label}]: ${evalRes.rejectionReason}`);
        shouldTryOlderVersions = true;
      }

      // Retry (c): List available versions via `apkeep -l -a PACKAGE -d apk-pure -o arch=ARCH` and try up to 3 older versions
      if (shouldTryOlderVersions && !ctx.signal.aborted) {
        const listed = await listApkeepVersions(ctx.packageId, ctx.arch, ctx.proxyUrl);
        logApkeepAttempt({
          level: listed.ok ? 'info' : 'warn',
          source: 'provider:apkeep:apk-pure:list',
          packageId: ctx.packageId,
          sanitizedCommand: listed.sanitizedCommand,
          exitCode: listed.exitCode,
          requestedArch: ctx.arch,
          archOption: ctx.arch,
          versionLabel: 'list',
          outputFiles: [],
          libArchs: [],
          resultText: listed.ok
            ? `Listed ${listed.versions.length} version(s): [${listed.versions.slice(0, 6).join(', ')}]`
            : `FAILED to list versions — ${listed.error}`,
        });

        const olderCandidates = listed.versions
          .filter((v) => !lastSeenVersion || v !== lastSeenVersion)
          .slice(0, 3);

        // If we already have a valid ARM fallback on disk (e.g. armeabi-v7a when arm64-v8a was requested)
        // and no older versions exist to try, deliver it immediately instead of deleting it!
        if (olderCandidates.length === 0 && lastArmFallbackSpec && fs.existsSync(sourceDir)) {
          const existingFiles = listDirectoryFilesWithSizes(sourceDir);
          if (existingFiles.length > 0) {
            const finalizedExisting = await finalizeDownloadedArtifacts({
              packageId: ctx.packageId,
              appTitle: ctx.appTitle,
              workDir: sourceDir,
              preferredFormat: ctx.preferredFormat,
            });
            if (finalizedExisting && finalizedExisting.isValidZip && finalizedExisting.sizeBytes > 0) {
              const archEval = await evaluateArchiveArchitecture(finalizedExisting.filePath, ctx.arch);
              if (archEval.hasAnyArm) {
                return {
                  success: true,
                  filePath: finalizedExisting.filePath,
                  filename: finalizedExisting.filename,
                  format: finalizedExisting.format,
                  sourceUsed: 'apk-pure',
                  versionName: finalizedExisting.versionName,
                  actualArch: archEval.foundAbis.includes('arm64-v8a') ? 'arm64-v8a' : 'armeabi-v7a',
                  isSplitArchive: finalizedExisting.isSplitArchive,
                  fallbackToArmv7: false,
                  archWarningAr: archEval.archWarningAr,
                  archWarningEn: archEval.archWarningEn,
                  includesObb: finalizedExisting.includesObb,
                  splitCount: finalizedExisting.splitCount,
                };
              }
            }
          }
        }

        for (const ver of olderCandidates) {
          if (ctx.signal.aborted) break;

          // Delete previous file before trying each older version
          fs.rmSync(sourceDir, { recursive: true, force: true });

          const pkgAtVer = `${ctx.packageId}@${ver}`;
          ctx.onProgress(
            0,
            `تجربة إصدار أقدم من apk-pure (${ver})...`,
            `Trying older apk-pure version (${ver})...`,
            { downloadedBytes: 0, totalBytes: null },
          );

          const verAttempt = await runApkeepAttempt({
            source: 'apk-pure',
            ctx,
            outDir: sourceDir,
            childEnv,
            packageSpec: pkgAtVer,
            archOption: ctx.arch,
          });

          if (verAttempt.fileTooLarge) {
            fs.rmSync(sourceDir, { recursive: true, force: true });
            return { success: false, fileTooLarge: true, error: verAttempt.error };
          }

          if (!verAttempt.ok) {
            logApkeepAttempt({
              level: 'warn',
              source: 'provider:apkeep:apk-pure',
              packageId: ctx.packageId,
              sanitizedCommand: verAttempt.sanitizedCommand,
              exitCode: verAttempt.exitCode,
              requestedArch: ctx.arch,
              archOption: ctx.arch,
              versionLabel: ver,
              outputFiles: verAttempt.outputFiles,
              libArchs: [],
              resultText: `FAILED (retry-c @${ver}) — ${verAttempt.error || 'apkeep failed'}`,
            });
            fs.rmSync(sourceDir, { recursive: true, force: true });
            subErrors.push(`apk-pure [@${ver}]: ${verAttempt.error}`);
            continue;
          }

          const verEval = await inspectAndEvaluateAttempt({
            ctx,
            source: 'apk-pure',
            outDir: sourceDir,
            attempt: verAttempt,
            archOption: ctx.arch,
            versionLabel: ver,
          });

          if (verEval.status === 'too_large') {
            fs.rmSync(sourceDir, { recursive: true, force: true });
            return { success: false, fileTooLarge: true, error: verEval.rejectionReason };
          }

          if (verEval.status === 'exact_accepted' && verEval.result) {
            return verEval.result;
          }

          if (verEval.status === 'arm_fallback' && verEval.result) {
            // Valid ARM version found on retry (c) — deliver with warning!
            return verEval.result;
          }

          if (verEval.foundAbis.length > 0 && !verEval.hasAnyArm) {
            onlyNonArmAbis = verEval.foundAbis;
          }
          fs.rmSync(sourceDir, { recursive: true, force: true });
          subErrors.push(`apk-pure [@${ver}]: ${verEval.rejectionReason}`);
        }

        // If all (c) versions failed/didn't produce exact match, yet (a)/(b) had a valid ARM package, re-fetch that ARM fallback once so valid ARM package is never discarded
        if (lastArmFallbackSpec && !ctx.signal.aborted) {
          fs.rmSync(sourceDir, { recursive: true, force: true });
          const recoveryAttempt = await runApkeepAttempt({
            source: 'apk-pure',
            ctx,
            outDir: sourceDir,
            childEnv,
            packageSpec: lastArmFallbackSpec.packageSpec,
            archOption: lastArmFallbackSpec.archOption,
          });
          if (recoveryAttempt.ok) {
            const recoveryEval = await inspectAndEvaluateAttempt({
              ctx,
              source: 'apk-pure',
              outDir: sourceDir,
              attempt: recoveryAttempt,
              archOption: lastArmFallbackSpec.archOption,
              versionLabel: 'latest-arm-fallback',
            });
            if (
              (recoveryEval.status === 'exact_accepted' || recoveryEval.status === 'arm_fallback') &&
              recoveryEval.result
            ) {
              return recoveryEval.result;
            }
          }
        }
      }

      fs.rmSync(sourceDir, { recursive: true, force: true });
    }

    const hadStall = subErrors.some((e) => /Stalled:/i.test(e));
    return {
      success: false,
      stallTimedOut: hadStall,
      onlyAvailableArchs: onlyNonArmAbis.length > 0 ? onlyNonArmAbis : undefined,
      error: `apkeep failed [${sourcesToTry.join(' -> ')}]: ${subErrors.join(' ; ')}`,
    };
  },
};
