import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import { finalizeDownloadedArtifacts, summarizeSingleLineError } from '../utils/bundler.ts';

const execFileAsync = promisify(execFile);

async function hasGplaycli(): Promise<boolean> {
  try {
    await execFileAsync('which', ['gplaycli'], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export const gplaycliProvider: ApkProvider = {
  id: 'gplaycli',
  name: 'gplaycli (Python)',

  async checkAvailable(): Promise<boolean> {
    return hasGplaycli();
  },

  async download(ctx: ProviderDownloadContext): Promise<ProviderDownloadResult> {
    const installed = await hasGplaycli();
    if (!installed) {
      return {
        success: false,
        error: 'Binary "gplaycli" is not installed in this runtime.',
      };
    }

    ctx.onProgress(
      62,
      'جاري التحميل عبر عميل gplaycli الاحتياطي...',
      'Attempting download via gplaycli Python fallback...',
    );

    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    if (ctx.proxyUrl) {
      childEnv.HTTP_PROXY = ctx.proxyUrl;
      childEnv.HTTPS_PROXY = ctx.proxyUrl;
    }

    const args = ['-d', ctx.packageId, '-f', ctx.workDir, '-p'];
    if (process.env.GPLAYCLI_CONFIG?.trim()) {
      args.push('-c', process.env.GPLAYCLI_CONFIG.trim());
    }

    try {
      await execFileAsync('gplaycli', args, {
        env: childEnv,
        timeout: 30_000,
        signal: ctx.signal,
        maxBuffer: 1024 * 1024 * 4,
      });

      const bundled = await finalizeDownloadedArtifacts({
        packageId: ctx.packageId,
        appTitle: ctx.appTitle,
        workDir: ctx.workDir,
        preferredFormat: ctx.preferredFormat,
      });

      if (!bundled) {
        return { success: false, error: 'gplaycli completed without producing an APK/OBB file.' };
      }

      return {
        success: true,
        filePath: bundled.filePath,
        filename: bundled.filename,
        format: bundled.format,
        includesObb: bundled.includesObb,
        splitCount: bundled.splitCount,
      };
    } catch (err) {
      const execErr = err as { stderr?: string; stdout?: string; message?: string };
      const raw = execErr.stderr?.trim() || execErr.stdout?.trim() || execErr.message || String(err);
      return {
        success: false,
        error: summarizeSingleLineError(raw),
      };
    }
  },
};
