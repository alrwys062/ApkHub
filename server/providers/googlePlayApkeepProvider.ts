import fs from 'node:fs';
import path from 'node:path';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import { finalizeDownloadedArtifacts, verifyArchiveArchitecture } from '../utils/bundler.ts';
import {
  APKEEP_STALL_TIMEOUT_MS,
  getApkeepMaxDurationMs,
  hasApkeepBinary,
  runCommandWithActivityTimeout,
} from '../utils/apkeepRunner.ts';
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
      fs.rmSync(outDir, { recursive: true, force: true });
      return {
        success: false,
        fileTooLarge: true,
        error: attempt.error,
      };
    }

    if (!attempt.ok) {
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
      return {
        success: false,
        error: 'google-play (apkeep) completed without APK/XAPK output.',
      };
    }

    if (
      !bundled.filePackageName ||
      bundled.filePackageName.toLowerCase() !== ctx.packageId.toLowerCase()
    ) {
      fs.rmSync(outDir, { recursive: true, force: true });
      return {
        success: false,
        error: `google-play: package name mismatch (expected ${ctx.packageId}, got ${bundled.filePackageName || 'unknown'})`,
      };
    }

    const archCheck = await verifyArchiveArchitecture(bundled.filePath, ctx.arch);
    if (!archCheck.valid) {
      fs.rmSync(outDir, { recursive: true, force: true });
      return {
        success: false,
        error: `google-play: ${archCheck.reason}`,
      };
    }

    return {
      success: true,
      filePath: bundled.filePath,
      filename: bundled.filename,
      format: bundled.format,
      sourceUsed: 'google-play',
      versionName: bundled.versionName,
      actualArch: ctx.arch,
      isSplitArchive: bundled.isSplitArchive,
      fallbackToArmv7: false,
      includesObb: bundled.includesObb,
      splitCount: bundled.splitCount,
    };
  },
};
