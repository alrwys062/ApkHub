import fs from 'node:fs';
import path from 'node:path';
import { fetch as undiciFetch } from 'undici';
import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';
import { DEVICE_PROFILES } from '../../shared/deviceProfiles.ts';
import { createProxyDispatcher } from '../utils/validation.ts';
import { finalizeDownloadedArtifacts } from '../utils/bundler.ts';

/**
 * Aurora Store Dispenser & Verified Public Repository Provider:
 * 1. Contacts Aurora Store's anonymous token dispenser to validate anonymous session capability.
 * 2. Checks official F-Droid verified repository (`f-droid.org/api/v1/packages/<pkg>`) for direct
 *    signed APK artifacts (allowing immediate real APK downloads for FOSS apps even without CLI binaries).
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

    ctx.onProgress(
      75,
      'جاري التحقق من مستودع F-Droid العام وخادم Aurora Dispenser...',
      'Checking F-Droid verified repo & Aurora Dispenser...',
    );

    let fdroidReason = 'Not published on F-Droid';

    // 1. Try direct verified F-Droid repo API first for open-source packages
    try {
      const fdroidApi = `https://f-droid.org/api/v1/packages/${encodeURIComponent(ctx.packageId)}`;
      const apiRes = await undiciFetch(fdroidApi, {
        dispatcher,
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(10_000)]),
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
            signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(25_000)]),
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

    if (ctx.signal.aborted) {
      return {
        success: false,
        error: `Timed out after 30s (${fdroidReason}).`,
      };
    }

    // 2. Contact Aurora Store Dispenser API for anonymous account status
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
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(10_000)]),
      });

      if (res.ok) {
        return {
          success: false,
          error: `${fdroidReason}; Aurora Dispenser issued an anonymous session, but Play binary tools (apkeep/gplaycli) are required for direct Google Play CDN streaming.`,
        };
      }
      return {
        success: false,
        error: `${fdroidReason}; Aurora Dispenser returned HTTP ${res.status}.`,
      };
    } catch (err) {
      const dispErr = err instanceof Error ? err.message : 'Aurora Dispenser unreachable';
      return {
        success: false,
        error: `${fdroidReason}; Aurora Dispenser failed: ${dispErr}.`,
      };
    }
  },
};
