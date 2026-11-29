import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import { finalizeDownloadedArtifacts } from '../utils/bundler.ts';

const execFileAsync = promisify(execFile);

async function hasBinary(name: string): Promise<boolean> {
  try {
    await execFileAsync('which', [name], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export const apkeepProvider: ApkProvider = {
  id: 'apkeep',
  name: 'apkeep',

  async checkAvailable(): Promise<boolean> {
    return hasBinary('apkeep');
  },

  async download(ctx: ProviderDownloadContext): Promise<ProviderDownloadResult> {
    const installed = await hasBinary('apkeep');
    if (!installed) {
      return {
        success: false,
        error: 'apkeep binary is not installed in this runtime (available in Docker image).',
      };
    }

    const sourcesToTry = ['apk-pure', 'f-droid', 'huawei-app-gallery'];
    if (process.env.APKEEP_PLAY_EMAIL && process.env.APKEEP_PLAY_TOKEN) {
      sourcesToTry.unshift('google-play');
    }

    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    if (ctx.proxyUrl) {
      childEnv.HTTP_PROXY = ctx.proxyUrl;
      childEnv.HTTPS_PROXY = ctx.proxyUrl;
    }

    let lastError = 'apkeep could not download from any configured source.';

    for (let i = 0; i < sourcesToTry.length; i += 1) {
      const source = sourcesToTry[i];
      ctx.onProgress(
        20 + i * 12,
        `جاري المحاولة عبر apkeep (${source})...`,
        `Trying apkeep source (${source})...`,
      );

      const args = ['-a', ctx.packageId, '-d', source, ctx.workDir];
      if (source === 'google-play' && process.env.APKEEP_PLAY_EMAIL && process.env.APKEEP_PLAY_TOKEN) {
        args.push('-e', process.env.APKEEP_PLAY_EMAIL, '-t', process.env.APKEEP_PLAY_TOKEN);
      }

      try {
        await execFileAsync('apkeep', args, {
          env: childEnv,
          timeout: 120_000,
          maxBuffer: 1024 * 1024 * 4,
        });

        const bundled = await finalizeDownloadedArtifacts({
          packageId: ctx.packageId,
          appTitle: ctx.appTitle,
          workDir: ctx.workDir,
          preferredFormat: ctx.preferredFormat,
        });

        if (bundled) {
          return {
            success: true,
            filePath: bundled.filePath,
            filename: bundled.filename,
            format: bundled.format,
            includesObb: bundled.includesObb,
            splitCount: bundled.splitCount,
          };
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    return { success: false, error: lastError };
  },
};
