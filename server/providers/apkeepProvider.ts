import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import { finalizeDownloadedArtifacts } from '../utils/bundler.ts';

const execFileAsync = promisify(execFile);
const DEFAULT_APKEEP_SOURCE = 'apk-pure';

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
        error: 'Binary "apkeep" is not installed in this runtime (installed inside Docker image).',
      };
    }

    // Default source is strictly apk-pure, followed by fallback sources
    const sourcesToTry = [DEFAULT_APKEEP_SOURCE, 'huawei-app-gallery', 'f-droid'];
    if (process.env.APKEEP_PLAY_EMAIL && process.env.APKEEP_PLAY_TOKEN) {
      sourcesToTry.splice(1, 0, 'google-play');
    }

    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    if (ctx.proxyUrl) {
      childEnv.HTTP_PROXY = ctx.proxyUrl;
      childEnv.HTTPS_PROXY = ctx.proxyUrl;
    }

    const subErrors: string[] = [];

    for (let i = 0; i < sourcesToTry.length; i += 1) {
      if (ctx.signal.aborted) {
        subErrors.push('Aborted due to 30s provider timeout');
        break;
      }

      const source = sourcesToTry[i];
      ctx.onProgress(
        20 + i * 8,
        `جاري المحاولة عبر apkeep (المصدر: ${source})...`,
        `Trying apkeep (source: ${source})...`,
      );

      const args = ['-a', ctx.packageId, '-d', source, ctx.workDir];
      if (source === 'google-play' && process.env.APKEEP_PLAY_EMAIL && process.env.APKEEP_PLAY_TOKEN) {
        args.push('-e', process.env.APKEEP_PLAY_EMAIL, '-t', process.env.APKEEP_PLAY_TOKEN);
      }

      try {
        await execFileAsync('apkeep', args, {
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
        subErrors.push(`${source}: completed without APK/XAPK output`);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        subErrors.push(`${source}: ${reason}`);
      }
    }

    return {
      success: false,
      error: `apkeep failed across [${sourcesToTry.join(', ')}] — ${subErrors.join(' ; ')}`,
    };
  },
};
