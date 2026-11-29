import fs from 'node:fs';
import path from 'node:path';
import { fetch as undiciFetch } from 'undici';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import { DEVICE_PROFILES } from '../../shared/deviceProfiles.ts';
import { createProxyDispatcher } from '../utils/validation.ts';
import { finalizeDownloadedArtifacts } from '../utils/bundler.ts';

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
      35,
      'جاري طلب جلسة مجهولة من خادم Aurora (gplayapi)...',
      'Requesting anonymous session via Aurora Dispenser (gplayapi)...',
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
      50,
      'جاري الاستعلام عن بيانات الحزمة من واجهة gplayapi...',
      'Querying Finsky delivery endpoints via gplayapi...',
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

      let index = 0;
      for (const dlUrl of downloadUrls.slice(0, 5)) {
        const fileRes = await undiciFetch(dlUrl, {
          dispatcher,
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(25_000)]),
        });
        if (!fileRes.ok) continue;
        const arrBuf = Buffer.from(await fileRes.arrayBuffer());
        const fileName = index === 0 ? `${ctx.packageId}.apk` : `config.${ctx.arch}_${index}.apk`;
        fs.writeFileSync(path.join(ctx.workDir, fileName), arrBuf);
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
      return {
        success: false,
        error: err instanceof Error ? err.message : 'gplayapi request failed.',
      };
    }
  },
};
