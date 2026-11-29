import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import type { ArchType } from '../../shared/types.ts';
import {
  finalizeDownloadedArtifacts,
  summarizeSingleLineError,
  verifyArchiveArchitecture,
} from '../utils/bundler.ts';
import {
  APKEEP_STALL_TIMEOUT_MS,
  getApkeepMaxDurationMs,
  hasApkeepBinary,
  runCommandWithActivityTimeout,
} from '../utils/apkeepRunner.ts';
import { checkFdroidPackageExists } from '../utils/fdroid.ts';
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

/**
 * Lists available versions via `apkeep -l` without `acknowledge_dangers`.
 */
export async function listApkeepVersions(
  packageId: string,
  arch?: ArchType,
  proxyUrl?: string,
): Promise<{ ok: boolean; versions: string[]; error?: string }> {
  const installed = await hasApkeepBinary();
  if (!installed) {
    return { ok: false, versions: [], error: 'apkeep binary is not installed.' };
  }

  const args = ['-l', '-a', packageId, '-d', 'apk-pure'];
  if (arch) {
    args.push('-o', `arch=${arch}`);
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
    const versions = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    return { ok: true, versions };
  } catch (err) {
    const execErr = err as { stderr?: string; stdout?: string; message?: string };
    const detail = execErr.stderr?.trim() || execErr.stdout?.trim() || execErr.message || String(err);
    return { ok: false, versions: [], error: summarizeSingleLineError(detail) };
  }
}

async function runApkeepAttempt(params: {
  source: 'apk-pure' | 'f-droid';
  ctx: ProviderDownloadContext;
  outDir: string;
  childEnv: NodeJS.ProcessEnv;
  archOverride?: ArchType;
}): Promise<{
  ok: boolean;
  stdout?: string;
  error?: string;
  timedOut?: boolean;
  stallTimedOut?: boolean;
  fileTooLarge?: boolean;
}> {
  const { source, ctx, outDir, childEnv, archOverride } = params;
  const targetArch = archOverride || ctx.arch;
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // Exact command format:
  // apk-pure: apkeep -a PACKAGE -d apk-pure -o 'acknowledge_dangers=true,arch=ARCH' OUTPUT_DIR
  const args = ['-a', ctx.packageId, '-d', source];
  if (source === 'apk-pure') {
    args.push('-o', `acknowledge_dangers=true,arch=${targetArch}`);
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
    let pendingXapkCandidate: ProviderDownloadResult | null = null;

    for (let i = 0; i < sourcesToTry.length; i += 1) {
      if (ctx.signal.aborted) {
        subErrors.push('Aborted by pipeline timeout');
        break;
      }

      const source = sourcesToTry[i];

      // Pre-check F-Droid API via HEAD request before invoking apkeep -d f-droid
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

      ctx.onProgress(
        0,
        source === 'apk-pure'
          ? 'جلب عبر apkeep (apk-pure)...'
          : 'جلب عبر apkeep (f-droid)...',
        source === 'apk-pure'
          ? 'Fetching via apkeep (apk-pure)...'
          : 'Fetching via apkeep (f-droid)...',
        { downloadedBytes: 0, totalBytes: null },
      );

      const sourceDir = path.join(ctx.workDir, source);
      let attempt = await runApkeepAttempt({ source, ctx, outDir: sourceDir, childEnv });

      if (attempt.fileTooLarge) {
        fs.rmSync(sourceDir, { recursive: true, force: true });
        return {
          success: false,
          fileTooLarge: true,
          error: attempt.error,
        };
      }

      // Retry f-droid once if extraction fails with "could not be extracted"
      if (
        !attempt.ok &&
        !attempt.timedOut &&
        source === 'f-droid' &&
        !ctx.signal.aborted &&
        /could not be extracted/i.test(attempt.error || '')
      ) {
        ctx.onProgress(
          0,
          'إعادة محاولة f-droid مرة واحدة بعد خطأ الاستخراج...',
          'Retrying f-droid once after extraction error...',
          { downloadedBytes: 0, totalBytes: null },
        );
        attempt = await runApkeepAttempt({ source, ctx, outDir: sourceDir, childEnv });
        if (attempt.fileTooLarge) {
          fs.rmSync(sourceDir, { recursive: true, force: true });
          return {
            success: false,
            fileTooLarge: true,
            error: attempt.error,
          };
        }
      }

      if (!attempt.ok) {
        fs.rmSync(sourceDir, { recursive: true, force: true });
        subErrors.push(`${source}: ${attempt.error}`);
        if (attempt.stallTimedOut) {
          ctx.onProgress(
            0,
            `توقّف المصدر (${source}) عن الإرسال لمدة 60 ثانية — جاري الانتقال للمصدر التالي...`,
            `Source (${source}) stalled for 60s — switching to next source...`,
            { downloadedBytes: 0, totalBytes: null, speedBytesPerSec: 0 },
          );
        }
        continue;
      }

      const reportedVersion = extractVersionFromApkeepOutput(
        attempt.stdout || '',
        sourceDir,
        ctx.packageId,
      );

      let bundled;
      try {
        bundled = await finalizeDownloadedArtifacts({
          packageId: ctx.packageId,
          appTitle: ctx.appTitle,
          workDir: sourceDir,
          preferredFormat: ctx.preferredFormat,
          reportedVersion,
        });
      } catch (err) {
        if (err instanceof FileTooLargeError) {
          fs.rmSync(sourceDir, { recursive: true, force: true });
          return {
            success: false,
            fileTooLarge: true,
            error: err.message,
          };
        }
        throw err;
      }

      if (!bundled) {
        subErrors.push(`${source}: completed without APK/XAPK output`);
        continue;
      }

      // Mandatory package name verification against requested packageId
      if (
        !bundled.filePackageName ||
        bundled.filePackageName.toLowerCase() !== ctx.packageId.toLowerCase()
      ) {
        fs.rmSync(sourceDir, { recursive: true, force: true });
        subErrors.push(
          `${source}: package name mismatch (expected ${ctx.packageId}, got ${bundled.filePackageName || 'unknown'})`,
        );
        continue;
      }

      // Mandatory lib/ architecture verification
      const archCheck = await verifyArchiveArchitecture(bundled.filePath, ctx.arch);
      if (!archCheck.valid) {
        fs.rmSync(sourceDir, { recursive: true, force: true });
        subErrors.push(`${source}: ${archCheck.reason}`);
        continue;
      }

      // If user requested Standard APK ("apk") and downloaded archive is actually a split XAPK:
      if (ctx.preferredFormat === 'apk' && bundled.isSplitArchive) {
        if (!pendingXapkCandidate) {
          pendingXapkCandidate = {
            success: true,
            filePath: bundled.filePath,
            filename: bundled.filename,
            format: bundled.format,
            sourceUsed: source,
            versionName: bundled.versionName,
            actualArch: ctx.arch,
            isSplitArchive: true,
            fallbackToArmv7: false,
            includesObb: bundled.includesObb,
            splitCount: bundled.splitCount,
          };
        }

        if (source === 'apk-pure' && ctx.arch !== 'armeabi-v7a' && !ctx.signal.aborted) {
          ctx.onProgress(
            0,
            'الملف الناتج مقسّم (XAPK)، جاري تجربة armeabi-v7a كبديل للحصول على APK قياسي...',
            'Downloaded file is split XAPK; trying armeabi-v7a fallback for a single APK...',
            { downloadedBytes: 0, totalBytes: null },
          );

          const armv7Dir = path.join(ctx.workDir, 'apk-pure-armv7');
          const armv7Attempt = await runApkeepAttempt({
            source: 'apk-pure',
            ctx,
            outDir: armv7Dir,
            childEnv,
            archOverride: 'armeabi-v7a',
          });

          if (armv7Attempt.fileTooLarge) {
            fs.rmSync(armv7Dir, { recursive: true, force: true });
            return {
              success: false,
              fileTooLarge: true,
              error: armv7Attempt.error,
            };
          }

          if (armv7Attempt.ok) {
            const armv7Ver = extractVersionFromApkeepOutput(
              armv7Attempt.stdout || '',
              armv7Dir,
              ctx.packageId,
            );
            let armv7Bundled = null;
            try {
              armv7Bundled = await finalizeDownloadedArtifacts({
                packageId: ctx.packageId,
                appTitle: ctx.appTitle,
                workDir: armv7Dir,
                preferredFormat: 'apk',
                reportedVersion: armv7Ver,
              });
            } catch (err) {
              if (err instanceof FileTooLargeError) {
                fs.rmSync(armv7Dir, { recursive: true, force: true });
                return {
                  success: false,
                  fileTooLarge: true,
                  error: err.message,
                };
              }
              throw err;
            }

            if (
              armv7Bundled &&
              !armv7Bundled.isSplitArchive &&
              armv7Bundled.filePackageName?.toLowerCase() === ctx.packageId.toLowerCase()
            ) {
              const armv7ArchCheck = await verifyArchiveArchitecture(
                armv7Bundled.filePath,
                'armeabi-v7a',
              );
              if (armv7ArchCheck.valid) {
                return {
                  success: true,
                  filePath: armv7Bundled.filePath,
                  filename: armv7Bundled.filename,
                  format: armv7Bundled.format,
                  sourceUsed: 'apk-pure',
                  versionName: armv7Bundled.versionName,
                  actualArch: 'armeabi-v7a',
                  isSplitArchive: false,
                  fallbackToArmv7: true,
                  includesObb: armv7Bundled.includesObb,
                  splitCount: armv7Bundled.splitCount,
                };
              }
            } else if (
              armv7Bundled &&
              armv7Bundled.filePackageName?.toLowerCase() !== ctx.packageId.toLowerCase()
            ) {
              subErrors.push(
                `apk-pure (armeabi-v7a fallback): package name mismatch (expected ${ctx.packageId}, got ${armv7Bundled.filePackageName || 'unknown'})`,
              );
            }
          }
          fs.rmSync(armv7Dir, { recursive: true, force: true });
          subErrors.push(`apk-pure (armeabi-v7a fallback): no standalone APK available (only XAPK)`);
        } else {
          subErrors.push(`${source}: returned XAPK while standalone APK was requested`);
        }

        continue;
      }

      return {
        success: true,
        filePath: bundled.filePath,
        filename: bundled.filename,
        format: bundled.format,
        sourceUsed: source,
        versionName: bundled.versionName,
        actualArch: ctx.arch,
        isSplitArchive: bundled.isSplitArchive,
        fallbackToArmv7: false,
        includesObb: bundled.includesObb,
        splitCount: bundled.splitCount,
      };
    }

    if (pendingXapkCandidate) {
      return pendingXapkCandidate;
    }

    const hadStall = subErrors.some((e) => /Stalled:/i.test(e));
    return {
      success: false,
      stallTimedOut: hadStall,
      error: `apkeep failed [${sourcesToTry.join(' -> ')}]: ${subErrors.join(' ; ')}`,
    };
  },
};
