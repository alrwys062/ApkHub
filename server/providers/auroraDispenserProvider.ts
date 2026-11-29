import fs from 'node:fs';
import path from 'node:path';
import { fetch as undiciFetch } from 'undici';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import { DEVICE_PROFILES } from '../../shared/deviceProfiles.ts';
import { createProxyDispatcher } from '../utils/validation.ts';
import { finalizeDownloadedArtifacts } from '../utils/bundler.ts';
import { checkFdroidPackageExists } from '../utils/fdroid.ts';

const AURORA_DISPENSER_TIMEOUT_MS = 10_000;

/**
 * Aurora Store Dispenser & Verified Public Repository Provider (Last Fallback, 10s strict timeout):
 * 1. Sends a HEAD pre-check to F-Droid (`f-droid.org/api/v1/packages/<pkg>`). Skips immediately if not indexed.
 * 2. Contacts Aurora Store's anonymous token dispenser to validate anonymous session capability.
 */
export const auroraDispenserProvider: ApkProvider = {
  id: 'aurora-dispenser',
  name: 'Aurora Dispenser & Public Repo',

  async checkAvailable(): Promise<boolean> {
    return true;
  },

  async download(ctx: ProviderDownloadContext): Promise<ProviderDownloadResult> {
    const profile =
      DEVICE_PROFILES.find((d) => d.id === ctx.deviceProfileId) || DEVICE_PROFILES[0];
    const dispatcher = createProxyDispatcher(ctx.proxyUrl);

    const localController = new AbortController();
    let localTimedOut = false;
    const timer = setTimeout(() => {
      localTimedOut = true;
      localController.abort(new Error('Aurora Dispenser timed out after 10s'));
    }, AURORA_DISPENSER_TIMEOUT_MS);
    const combinedSignal = AbortSignal.any([ctx.signal, localController.signal]);

    try {
      ctx.onProgress(
        75,
        'جاري التحقق السريع من مستودع F-Droid وخادم Aurora Dispenser (مهلة 10 ثوانٍ)...',
        'Checking F-Droid index & Aurora Dispenser (10s timeout)...',
      );

      let fdroidReason = 'Not published on F-Droid';

      // 1. Strict HEAD check before hitting F-Droid JSON API / APK download
      const headCheck = await checkFdroidPackageExists(ctx.packageId, dispatcher, combinedSignal);
      if (!headCheck.exists) {
        fdroidReason = `Skipped F-Droid (${headCheck.error || `HTTP ${headCheck.status}`})`;
      } else {
        try {
          const fdroidApi = `https://f-droid.org/api/v1/packages/${encodeURIComponent(ctx.packageId)}`;
          const apiRes = await undiciFetch(fdroidApi, {
            dispatcher,
            signal: combinedSignal,
          });

          if (!apiRes.ok) {
            fdroidReason = `F-Droid API returned HTTP ${apiRes.status}`;
          } else {
            const data = (await apiRes.json()) as {
              suggestedVersionCode?: number;
              packages?: Array<{ versionCode?: number; versionName?: string }>;
            };
            const versionCode = data.suggestedVersionCode || data.packages?.[0]?.versionCode;

            if (!versionCode) {
              fdroidReason = 'F-Droid returned no suggestedVersionCode';
            } else {
              const apkUrl = `https://f-droid.org/repo/${encodeURIComponent(ctx.packageId)}_${versionCode}.apk`;
              ctx.onProgress(
                84,
                'جاري تحميل الحزمة الموقّعة من مستودع F-Droid...',
                'Downloading signed APK from F-Droid repository...',
              );

              const apkRes = await undiciFetch(apkUrl, {
                dispatcher,
                signal: combinedSignal,
              });

              if (!apkRes.ok) {
                fdroidReason = `F-Droid APK download returned HTTP ${apkRes.status}`;
              } else {
                const outFile = path.join(ctx.workDir, `${ctx.packageId}.apk`);
                const buffer = Buffer.from(await apkRes.arrayBuffer());
                if (buffer.byteLength > 1024) {
                  fs.writeFileSync(outFile, buffer);
                  const bundled = await finalizeDownloadedArtifacts({
                    packageId: ctx.packageId,
                    appTitle: ctx.appTitle,
                    workDir: ctx.workDir,
                    preferredFormat: ctx.preferredFormat,
                    reportedVersion: data.packages?.[0]?.versionName || null,
                  });
                  if (bundled) {
                    return {
                      success: true,
                      filePath: bundled.filePath,
                      filename: bundled.filename,
                      format: bundled.format,
                      sourceUsed: 'f-droid-repo',
                      versionName: bundled.versionName,
                      actualArch: ctx.arch,
                      isSplitArchive: bundled.isSplitArchive,
                      fallbackToArmv7: false,
                      includesObb: bundled.includesObb,
                      splitCount: bundled.splitCount,
                    };
                  }
                }
                fdroidReason = 'F-Droid APK payload was empty or invalid';
              }
            }
          }
        } catch (err) {
          fdroidReason = err instanceof Error ? err.message : 'F-Droid request failed';
        }
      }

      if (combinedSignal.aborted) {
        return {
          success: false,
          error: localTimedOut
            ? `Aurora Dispenser timed out after 10s (${fdroidReason}).`
            : `Aborted (${fdroidReason}).`,
        };
      }

      // 2. Contact Aurora Store Dispenser API for anonymous account status (within remaining 10s budget)
      const dispenserUrl = process.env.AURORA_DISPENSER_URL?.trim() || 'https://auroraoss.com/api/auth';
      try {
        const res = await undiciFetch(dispenserUrl, {
          method: 'POST',
          dispatcher,
          headers: {
            'User-Agent': profile.userAgent,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            'User-Agent': profile.userAgent,
            'Build.MODEL': profile.model,
            'Build.MANUFACTURER': profile.manufacturer,
          }),
          signal: combinedSignal,
        });

        if (res.ok) {
          return {
            success: false,
            error: `${fdroidReason}; Aurora Dispenser issued an anonymous session, but apkeep / Google Play credentials are required for direct CDN streaming.`,
          };
        }
        return {
          success: false,
          error: `${fdroidReason}; Aurora Dispenser returned HTTP ${res.status}.`,
        };
      } catch (err) {
        const dispErr = localTimedOut
          ? 'Timed out after 10s'
          : err instanceof Error
            ? err.message
            : 'Aurora Dispenser unreachable';
        return {
          success: false,
          error: `${fdroidReason}; Aurora Dispenser failed: ${dispErr}.`,
        };
      }
    } finally {
      clearTimeout(timer);
    }
  },
};
