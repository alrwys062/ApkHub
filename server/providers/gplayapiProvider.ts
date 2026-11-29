import path from 'node:path';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { fetch as undiciFetch } from 'undici';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import { DEVICE_PROFILES } from '../../shared/deviceProfiles.ts';
import { createProxyDispatcher } from '../utils/validation.ts';
import { finalizeDownloadedArtifacts } from '../utils/bundler.ts';
import { getApkeepMaxDurationMs } from '../utils/apkeepRunner.ts';
import { getMaxPackageBytes } from '../utils/storageConfig.ts';
import {
  FileTooLargeError,
  StreamStalledError,
  streamWebBodyToFileWithSha256,
} from '../utils/streaming.ts';

interface DispenserAuthResponse {
  email?: string;
  authToken?: string;
  gsfId?: string;
  deviceConfigToken?: string;
}

async function fetchAuroraDispenserToken(
  userAgent: string,
  proxyUrl: string,
  parentSignal: AbortSignal,
): Promise<DispenserAuthResponse | null> {
  const dispenserUrl = process.env.AURORA_DISPENSER_URL?.trim() || 'https://auroraoss.com/api/auth';
  const dispatcher = createProxyDispatcher(proxyUrl);

  try {
    const res = await undiciFetch(dispenserUrl, {
      method: 'POST',
      dispatcher,
      headers: {
        'User-Agent': userAgent,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        'User-Agent': userAgent,
        'Build.HARDWARE': 'husky',
        'Build.MODEL': 'Pixel 8 Pro',
        'Platforms': 'arm64-v8a,armeabi-v7a,armeabi',
      }),
      signal: AbortSignal.any([parentSignal, AbortSignal.timeout(12_000)]),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as DispenserAuthResponse;
    if (json.authToken && json.gsfId) {
      return json;
    }
    return null;
  } catch {
    return null;
  }
}

export const gplayapiProvider: ApkProvider = {
  id: 'gplayapi',
  name: 'gplayapi (Aurora Protocol)',

  async checkAvailable(): Promise<boolean> {
    // Pure Node/HTTP Aurora Finsky protocol client is always available
    return true;
  },

  async download(ctx: ProviderDownloadContext): Promise<ProviderDownloadResult> {
    const profile =
      DEVICE_PROFILES.find((d) => d.id === ctx.deviceProfileId) || DEVICE_PROFILES[0];
    const dispatcher = createProxyDispatcher(ctx.proxyUrl);

    ctx.onProgress(
      0,
      'جاري طلب جلسة مجهولة من خادم Aurora (gplayapi)...',
      'Requesting anonymous session via Aurora Dispenser (gplayapi)...',
      { downloadedBytes: 0, totalBytes: null, speedBytesPerSec: 0 },
    );

    const auth = await fetchAuroraDispenserToken(profile.userAgent, ctx.proxyUrl, ctx.signal);
    if (!auth?.authToken || !auth?.gsfId) {
      return {
        success: false,
        error: ctx.signal.aborted
          ? 'Timed out after 30s while requesting anonymous session from Aurora dispenser.'
          : 'Aurora dispenser could not issue an anonymous gplayapi session token (service unavailable or rate-limited).',
      };
    }

    ctx.onProgress(
      0,
      'جاري الاستعلام عن بيانات الحزمة من واجهة gplayapi...',
      'Querying Finsky delivery endpoints via gplayapi...',
      { downloadedBytes: 0, totalBytes: null, speedBytesPerSec: 0 },
    );

    try {
      const headers = {
        Authorization: `Bearer ${auth.authToken}`,
        'X-DFE-Device-Id': auth.gsfId,
        'User-Agent': profile.userAgent,
        'Accept-Language': `${ctx.country.toLowerCase()}-${ctx.country}`,
        'X-DFE-Enabled-Experiments': 'cl:billing.select_add_instrument_by_default',
        'X-DFE-Client-Id': 'am-android-google',
      };

      const detailsUrl = `https://android.clients.google.com/fdfe/details?doc=${encodeURIComponent(ctx.packageId)}`;
      const detailsRes = await undiciFetch(detailsUrl, {
        dispatcher,
        headers,
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(15_000)]),
      });

      if (!detailsRes.ok) {
        return {
          success: false,
          error: `gplayapi Finsky details returned HTTP ${detailsRes.status}.`,
        };
      }

      const rawBuf = Buffer.from(await detailsRes.arrayBuffer());
      const rawText = rawBuf.toString('latin1');
      const downloadUrls = rawText.match(/https:\/\/[^\x00-\x1f\s"']*(?:gvt1\.com|googleusercontent\.com)[^\x00-\x1f\s"']*/g);

      if (!downloadUrls || downloadUrls.length === 0) {
        return {
          success: false,
          error: 'gplayapi session established, but Finsky delivery requires full protobuf purchase handshake for this package.',
        };
      }

      const maxPackageBytes = getMaxPackageBytes();
      const maxDurationMs = getApkeepMaxDurationMs();
      let index = 0;
      let accumulatedBytes = 0;
      for (const dlUrl of downloadUrls.slice(0, 5)) {
        const fileRes = await undiciFetch(dlUrl, {
          dispatcher,
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(maxDurationMs)]),
        });
        if (!fileRes.ok) continue;

        const fileName = index === 0 ? `${ctx.packageId}.apk` : `config.${ctx.arch}_${index}.apk`;
        const destPath = path.join(ctx.workDir, fileName);
        const remainingCap = maxPackageBytes - accumulatedBytes;
        if (remainingCap <= 0) {
          throw new FileTooLargeError(accumulatedBytes + 1, maxPackageBytes);
        }

        const written = await streamWebBodyToFileWithSha256({
          body: fileRes.body as unknown as WebReadableStream<Uint8Array> | null,
          contentLengthHeader: fileRes.headers.get('content-length'),
          destPath,
          maxBytes: remainingCap,
          signal: ctx.signal,
          onProgress: (downloadedBytes, totalBytes, speedBytesPerSec) => {
            const totalCurrent = accumulatedBytes + downloadedBytes;
            const pct =
              totalBytes && totalBytes > 0
                ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
                : 0;
            const mbStr = (totalCurrent / (1024 * 1024)).toFixed(2);
            const totalStr =
              totalBytes && totalBytes > 0
                ? ` / ${((accumulatedBytes + totalBytes) / (1024 * 1024)).toFixed(2)} MB`
                : ' MB';
            ctx.onProgress(
              pct,
              `جلب عبر gplayapi (${mbStr}${totalStr})...`,
              `Fetching via gplayapi (${mbStr}${totalStr})...`,
              { downloadedBytes: totalCurrent, totalBytes, speedBytesPerSec },
            );
          },
        });
        accumulatedBytes += written.sizeBytes;
        index += 1;
      }

      const bundled = await finalizeDownloadedArtifacts({
        packageId: ctx.packageId,
        appTitle: ctx.appTitle,
        workDir: ctx.workDir,
        preferredFormat: ctx.preferredFormat,
      });

      if (!bundled) {
        return { success: false, error: 'gplayapi produced no downloadable APK artifacts.' };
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
      if (err instanceof FileTooLargeError) {
        return {
          success: false,
          fileTooLarge: true,
          error: err.message,
        };
      }
      if (err instanceof StreamStalledError) {
        return {
          success: false,
          stallTimedOut: true,
          error: err.message,
        };
      }
      return {
        success: false,
        error: err instanceof Error ? err.message : 'gplayapi request failed.',
      };
    }
  },
};
