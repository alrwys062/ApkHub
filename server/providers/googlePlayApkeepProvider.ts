import fs from 'node:fs';
import path from 'node:path';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import type { ArchType } from '../../shared/types.ts';
import { evaluateArchiveArchitecture, finalizeDownloadedArtifacts } from '../utils/bundler.ts';
import {
  APKEEP_STALL_TIMEOUT_MS,
  formatOutputFilesSummary,
  getApkeepMaxDurationMs,
  hasApkeepBinary,
  listDirectoryFilesWithSizes,
  runCommandWithActivityTimeout,
} from '../utils/apkeepRunner.ts';
import { saveLastRejectedFile } from '../utils/rejectedFile.ts';
import { appendLog } from '../utils/store.ts';
import { FileTooLargeError } from '../utils/streaming.ts';

export function hasGooglePlayCredentials(): boolean {
  return Boolean(
    process.env.GOOGLE_EMAIL?.trim() && process.env.GOOGLE_AAS_TOKEN?.trim(),
  );
}

/**
 * Optional Google Play provider powered by `apkeep -d google-play`.
 * Active ONLY when `GOOGLE_EMAIL` and `GOOGLE_AAS_TOKEN` environment variables are configured.
 */
export const googlePlayApkeepProvider: ApkProvider = {
  id: 'google-play',
  name: 'google-play (apkeep)',

  async checkAvailable(): Promise<boolean> {
    if (!hasGooglePlayCredentials()) return false;
    return hasApkeepBinary();
  },

  async download(ctx: ProviderDownloadContext): Promise<ProviderDownloadResult> {
    const email = process.env.GOOGLE_EMAIL?.trim();
    const aasToken = process.env.GOOGLE_AAS_TOKEN?.trim();

    if (!email || !aasToken) {
      return {
        success: false,
        error: 'google-play provider disabled: GOOGLE_EMAIL and GOOGLE_AAS_TOKEN are not configured.',
      };
    }

    const installed = await hasApkeepBinary();
    if (!installed) {
      return {
        success: false,
        error: 'Binary "apkeep" is not installed in this runtime.',
      };
    }

    const outDir = path.join(ctx.workDir, 'google-play');
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });

    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    if (ctx.proxyUrl) {
      childEnv.HTTP_PROXY = ctx.proxyUrl;
      childEnv.HTTPS_PROXY = ctx.proxyUrl;
    }

    ctx.onProgress(
      0,
      'جلب مباشر من Google Play عبر apkeep...',
      'Fetching directly from Google Play via apkeep...',
      { downloadedBytes: 0, totalBytes: null },
    );

    const attempt = await runCommandWithActivityTimeout({
      command: 'apkeep',
      args: ['-a', ctx.packageId, '-d', 'google-play', '-e', email, '-t', aasToken, outDir],
      outDir,
      env: childEnv,
      signal: ctx.signal,
      sourceLabel: 'google-play (apkeep)',
      stallTimeoutMs: APKEEP_STALL_TIMEOUT_MS,
      maxDurationMs: getApkeepMaxDurationMs(),
      onProgress: ctx.onProgress,
    });

    if (attempt.fileTooLarge) {
      appendLog({
        level: 'warn',
        source: 'provider:google-play',
        packageId: ctx.packageId,
        message: [
          `Cmd: ${attempt.sanitizedCommand}`,
          `ExitCode: ${attempt.exitCode ?? 'null'} | RequestedArch: ${ctx.arch}`,
          `Files: ${formatOutputFilesSummary(attempt.outputFiles)}`,
          `Result: REJECTED — ${attempt.error}`,
        ].join('\n'),
      });
      fs.rmSync(outDir, { recursive: true, force: true });
      return {
        success: false,
        fileTooLarge: true,
        error: attempt.error,
      };
    }

    if (!attempt.ok) {
      appendLog({
        level: 'warn',
        source: 'provider:google-play',
        packageId: ctx.packageId,
        message: [
          `Cmd: ${attempt.sanitizedCommand}`,
          `ExitCode: ${attempt.exitCode ?? 'null'} | RequestedArch: ${ctx.arch}`,
          `Files: ${formatOutputFilesSummary(attempt.outputFiles)}`,
          `Result: FAILED — ${attempt.error || 'apkeep google-play download failed'}`,
        ].join('\n'),
      });
      fs.rmSync(outDir, { recursive: true, force: true });
      return {
        success: false,
        error: attempt.error || 'apkeep google-play download failed.',
      };
    }

    let bundled;
    try {
      bundled = await finalizeDownloadedArtifacts({
        packageId: ctx.packageId,
        appTitle: ctx.appTitle,
        workDir: outDir,
        preferredFormat: ctx.preferredFormat,
      });
    } catch (err) {
      if (err instanceof FileTooLargeError) {
        fs.rmSync(outDir, { recursive: true, force: true });
        return {
          success: false,
          fileTooLarge: true,
          error: err.message,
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
          reason: 'Output contained no valid .apk/.xapk/.apks artifact',
          source: 'google-play',
        });
      }
      appendLog({
        level: 'warn',
        source: 'provider:google-play',
        packageId: ctx.packageId,
        message: [
          `Cmd: ${attempt.sanitizedCommand}`,
          `ExitCode: ${attempt.exitCode ?? 'null'} | RequestedArch: ${ctx.arch}`,
          `Files: ${formatOutputFilesSummary(attempt.outputFiles)}`,
          `Result: REJECTED — completed without valid APK/XAPK/APKS output`,
        ].join('\n'),
      });
      fs.rmSync(outDir, { recursive: true, force: true });
      return {
        success: false,
        error: 'google-play (apkeep) completed without APK/XAPK output.',
      };
    }

    if (bundled.sizeBytes === 0 || !bundled.isValidZip) {
      const reason =
        bundled.sizeBytes === 0
          ? 'Zero-byte empty file'
          : `Corrupt or unreadable ZIP/APK (${bundled.zipError || 'invalid archive'})`;
      await saveLastRejectedFile({
        sourceFilePath: bundled.filePath,
        filename: bundled.filename,
        packageId: ctx.packageId,
        reason,
        source: 'google-play',
        libArchs: bundled.libArchs,
      });
      appendLog({
        level: 'warn',
        source: 'provider:google-play',
        packageId: ctx.packageId,
        message: [
          `Cmd: ${attempt.sanitizedCommand}`,
          `ExitCode: ${attempt.exitCode ?? 'null'} | RequestedArch: ${ctx.arch}`,
          `Files: ${formatOutputFilesSummary(attempt.outputFiles)}`,
          `LibArchs: [${bundled.libArchs.join(', ') || 'none'}]`,
          `Result: REJECTED — ${reason}`,
        ].join('\n'),
      });
      fs.rmSync(outDir, { recursive: true, force: true });
      return { success: false, error: `google-play: ${reason}` };
    }

    if (
      !bundled.filePackageName ||
      bundled.filePackageName.toLowerCase() !== ctx.packageId.toLowerCase()
    ) {
      const reason = `Package name mismatch (expected ${ctx.packageId}, got ${bundled.filePackageName || 'unknown'})`;
      await saveLastRejectedFile({
        sourceFilePath: bundled.filePath,
        filename: bundled.filename,
        packageId: ctx.packageId,
        reason,
        source: 'google-play',
        libArchs: bundled.libArchs,
      });
      appendLog({
        level: 'warn',
        source: 'provider:google-play',
        packageId: ctx.packageId,
        message: [
          `Cmd: ${attempt.sanitizedCommand}`,
          `ExitCode: ${attempt.exitCode ?? 'null'} | RequestedArch: ${ctx.arch}`,
          `Files: ${formatOutputFilesSummary(attempt.outputFiles)}`,
          `LibArchs: [${bundled.libArchs.join(', ') || 'none'}]`,
          `Result: REJECTED — ${reason}`,
        ].join('\n'),
      });
      fs.rmSync(outDir, { recursive: true, force: true });
      return { success: false, error: `google-play: ${reason}` };
    }

    const archEval = await evaluateArchiveArchitecture(bundled.filePath, ctx.arch);
    if (!archEval.isValidZip || !archEval.hasAnyArm) {
      const reason = archEval.reason || `No ARM architecture in lib/: found [${archEval.foundAbis.join(', ')}]`;
      await saveLastRejectedFile({
        sourceFilePath: bundled.filePath,
        filename: bundled.filename,
        packageId: ctx.packageId,
        reason,
        source: 'google-play',
        libArchs: archEval.foundAbis,
      });
      appendLog({
        level: 'warn',
        source: 'provider:google-play',
        packageId: ctx.packageId,
        message: [
          `Cmd: ${attempt.sanitizedCommand}`,
          `ExitCode: ${attempt.exitCode ?? 'null'} | RequestedArch: ${ctx.arch}`,
          `Files: ${formatOutputFilesSummary(attempt.outputFiles)}`,
          `LibArchs: [${archEval.foundAbis.join(', ') || 'none'}]`,
          `Result: REJECTED — ${reason}`,
        ].join('\n'),
      });
      fs.rmSync(outDir, { recursive: true, force: true });
      return {
        success: false,
        onlyAvailableArchs: archEval.foundAbis.length > 0 ? archEval.foundAbis : undefined,
        error: `google-play: ${reason}`,
      };
    }

    const resolvedActualArch: ArchType = archEval.exactMatch
      ? ctx.arch
      : archEval.foundAbis.includes('arm64-v8a')
        ? 'arm64-v8a'
        : 'armeabi-v7a';

    appendLog({
      level: archEval.archWarningAr ? 'warn' : 'info',
      source: 'provider:google-play',
      packageId: ctx.packageId,
      message: [
        `Cmd: ${attempt.sanitizedCommand}`,
        `ExitCode: ${attempt.exitCode ?? 'null'} | RequestedArch: ${ctx.arch} | Version: ${bundled.versionName || 'unknown'}`,
        `Files: ${formatOutputFilesSummary(attempt.outputFiles)}`,
        `LibArchs: [${archEval.foundAbis.join(', ') || 'none (no lib/)'}]`,
        `Result: ${archEval.archWarningEn ? `ACCEPTED (${archEval.archWarningEn})` : 'ACCEPTED'}`,
      ].join('\n'),
    });

    return {
      success: true,
      filePath: bundled.filePath,
      filename: bundled.filename,
      format: bundled.format,
      sourceUsed: 'google-play',
      versionName: bundled.versionName,
      actualArch: resolvedActualArch,
      isSplitArchive: bundled.isSplitArchive,
      fallbackToArmv7: false,
      archWarningAr: archEval.archWarningAr,
      archWarningEn: archEval.archWarningEn,
      includesObb: bundled.includesObb,
      splitCount: bundled.splitCount,
    };
  },
};
