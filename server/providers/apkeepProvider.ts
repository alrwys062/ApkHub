import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import {
  finalizeDownloadedArtifacts,
  summarizeSingleLineError,
  verifyArchiveArchitecture,
} from '../utils/bundler.ts';

const execFileAsync = promisify(execFile);

async function hasBinary(name: string): Promise<boolean> {
  try {
    await execFileAsync('which', [name], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function runApkeepAttempt(params: {
  source: string;
  ctx: ProviderDownloadContext;
  outDir: string;
  childEnv: NodeJS.ProcessEnv;
}): Promise<{ ok: boolean; error?: string }> {
  const { source, ctx, outDir, childEnv } = params;
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const args = ['-a', ctx.packageId, '-d', source];
  if (source === 'apk-pure') {
    args.push('-o', `acknowledge_dangers=true,arch=${ctx.arch}`);
  } else if (
    source === 'google-play' &&
    process.env.APKEEP_PLAY_EMAIL &&
    process.env.APKEEP_PLAY_TOKEN
  ) {
    args.push('-e', process.env.APKEEP_PLAY_EMAIL, '-t', process.env.APKEEP_PLAY_TOKEN);
  }
  args.push(outDir);

  try {
    await execFileAsync('apkeep', args, {
      env: childEnv,
      timeout: 30_000,
      signal: ctx.signal,
      maxBuffer: 1024 * 1024 * 4,
    });
    return { ok: true };
  } catch (err) {
    const execErr = err as { stderr?: string; stdout?: string; message?: string };
    const detail = execErr.stderr?.trim() || execErr.stdout?.trim() || execErr.message || String(err);
    return { ok: false, error: summarizeSingleLineError(detail) };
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

    // Order strictly: apk-pure first, optional google-play if configured, f-droid strictly last
    const sourcesToTry = ['apk-pure'];
    if (process.env.APKEEP_PLAY_EMAIL && process.env.APKEEP_PLAY_TOKEN) {
      sourcesToTry.push('google-play');
    }
    sourcesToTry.push('f-droid');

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
        20 + i * 10,
        `جاري المحاولة عبر apkeep (المصدر: ${source})...`,
        `Trying apkeep (source: ${source})...`,
      );

      const sourceDir = path.join(ctx.workDir, source);
      let attempt = await runApkeepAttempt({ source, ctx, outDir: sourceDir, childEnv });

      // Retry f-droid once if extraction fails with "could not be extracted"
      if (
        !attempt.ok &&
        source === 'f-droid' &&
        !ctx.signal.aborted &&
        /could not be extracted/i.test(attempt.error || '')
      ) {
        ctx.onProgress(
          25 + i * 10,
          'إعادة محاولة f-droid بعد خطأ الاستخراج...',
          'Retrying f-droid once after extraction error...',
        );
        attempt = await runApkeepAttempt({ source, ctx, outDir: sourceDir, childEnv });
      }

      if (!attempt.ok) {
        subErrors.push(`${source}: ${attempt.error}`);
        continue;
      }

      const bundled = await finalizeDownloadedArtifacts({
        packageId: ctx.packageId,
        appTitle: ctx.appTitle,
        workDir: sourceDir,
        preferredFormat: ctx.preferredFormat,
      });

      if (!bundled) {
        subErrors.push(`${source}: completed without APK/XAPK output`);
        continue;
      }

      const archCheck = await verifyArchiveArchitecture(bundled.filePath, ctx.arch);
      if (!archCheck.valid) {
        fs.rmSync(sourceDir, { recursive: true, force: true });
        subErrors.push(`${source}: ${archCheck.reason}`);
        continue;
      }

      return {
        success: true,
        filePath: bundled.filePath,
        filename: bundled.filename,
        format: bundled.format,
        includesObb: bundled.includesObb,
        splitCount: bundled.splitCount,
      };
    }

    return {
      success: false,
      error: `apkeep failed across [${sourcesToTry.join(' -> ')}]: ${subErrors.join(' ; ')}`,
    };
  },
};
