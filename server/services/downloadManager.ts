import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ArchType, DownloadJobEvent, PackageFormat } from '../../shared/types.ts';
import { buildDownloadFilename, sanitizeVersionForFilename } from '../../shared/filename.ts';
import { appendDownloadLog, appendLog, getStore, saveStore } from '../utils/store.ts';
import { findValidCacheEntry, getCacheEntryByKey, storeInCache } from '../utils/cache.ts';
import { PROVIDERS_MAP } from '../providers/registry.ts';
import {
  buildFileAnalysisMetadata,
  extractApkSigningCertSha256,
  inspectArchiveContents,
  summarizeSingleLineError,
  verifyArchiveArchitecture,
} from '../utils/bundler.ts';
import { resolveConfinedPath, resolveProxyUrlForCountry } from '../utils/validation.ts';

const TMP_BASE_DIR = path.resolve(process.cwd(), 'server', 'tmp');

interface JobRecord {
  latestEvent: DownloadJobEvent;
  emitter: EventEmitter;
}

const jobs = new Map<string, JobRecord>();

// Clean up finished job records after 15 minutes
function scheduleJobCleanup(jobId: string): void {
  const timer = setTimeout(() => {
    jobs.delete(jobId);
  }, 15 * 60 * 1000);
  timer.unref();
}

export function getJobRecord(jobId: string): JobRecord | undefined {
  return jobs.get(jobId);
}

function emitJobEvent(jobId: string, event: DownloadJobEvent): void {
  const record = jobs.get(jobId);
  if (!record) return;
  record.latestEvent = event;
  record.emitter.emit('update', event);
}

export function startDownloadJob(params: {
  packageId: string;
  appTitle: string;
  arch: ArchType;
  androidApi: number;
  country: string;
  deviceProfileId: string;
  preferredFormat: PackageFormat;
}): DownloadJobEvent {
  const jobId = crypto.randomUUID();
  const initialEvent: DownloadJobEvent = {
    jobId,
    packageId: params.packageId,
    status: 'checking-cache',
    percent: 10,
    triedProviders: [],
    messageAr: 'جاري التحقق من ذاكرة التخزين المؤقت (24 ساعة)...',
    messageEn: 'Checking 24-hour file cache...',
  };

  const emitter = new EventEmitter();
  jobs.set(jobId, { latestEvent: initialEvent, emitter });

  // Execute async pipeline without blocking the HTTP response
  void runPipeline(jobId, params);

  return initialEvent;
}

async function runPipeline(
  jobId: string,
  params: {
    packageId: string;
    appTitle: string;
    arch: ArchType;
    androidApi: number;
    country: string;
    deviceProfileId: string;
    preferredFormat: PackageFormat;
  },
): Promise<void> {
  const store = getStore();
  let workDir = '';

  try {
    // 1. Check 24h Cache first
    const cached = findValidCacheEntry(
      params.packageId,
      params.arch,
      params.androidApi,
      params.preferredFormat,
    );

    if (cached) {
      store.stats.cacheHits += 1;
      store.stats.totalDownloads += 1;
      saveStore();

      const resolvedSource = cached.sourceUsed || cached.providerUsed;
      const actualArch = cached.actualArch || cached.arch;
      const isSplitArchive =
        cached.isSplitArchive ?? cached.filename.toLowerCase().endsWith('.xapk');

      let fileInfo = cached.fileInfo;
      if (!fileInfo) {
        const diskEntry = getCacheEntryByKey(cached.cacheKey);
        if (diskEntry) {
          const inspectedCached = await inspectArchiveContents(diskEntry.filePath);
          fileInfo = buildFileAnalysisMetadata({
            inspected: inspectedCached,
            expectedPackageId: params.packageId,
            expectedArch: actualArch,
          });
        }
      }

      appendDownloadLog({
        packageId: params.packageId,
        appTitle: params.appTitle,
        filename: cached.filename,
        format: cached.format,
        sizeBytes: cached.sizeBytes,
        requestedArch: params.arch,
        actualArch,
        versionName: cached.versionName ?? null,
        providerUsed: cached.providerUsed,
        sourceUsed: resolvedSource,
        fromCache: true,
      });

      emitJobEvent(jobId, {
        jobId,
        packageId: params.packageId,
        status: 'completed',
        percent: 100,
        activeProvider: cached.providerUsed,
        triedProviders: [cached.providerUsed],
        messageAr: 'تم العثور على الملف في الكاش (24 ساعة) وتحليله والتحقق منه بنجاح.',
        messageEn: 'Served from 24h cache with verified package & SHA256 inspection.',
        result: {
          cacheKey: cached.cacheKey,
          downloadUrl: `/api/download/file/${cached.cacheKey}`,
          filename: cached.filename,
          sizeBytes: cached.sizeBytes,
          sha256: cached.sha256,
          certSha256: cached.certSha256 ?? null,
          format: cached.format,
          providerUsed: cached.providerUsed,
          sourceUsed: resolvedSource,
          versionName: cached.versionName ?? null,
          requestedArch: params.arch,
          actualArch,
          preferredFormat: cached.preferredFormat || params.preferredFormat,
          isSplitArchive,
          fallbackToArmv7: Boolean(cached.fallbackToArmv7),
          fileInfo,
          fromCache: true,
          expiresAt: cached.expiresAt,
          includesObb: cached.includesObb,
          splitCount: cached.splitCount,
        },
      });
      scheduleJobCleanup(jobId);
      return;
    }

    // 2. Prepare confined working directory
    fs.mkdirSync(TMP_BASE_DIR, { recursive: true });
    workDir = resolveConfinedPath(TMP_BASE_DIR, jobId);
    fs.mkdirSync(workDir, { recursive: true });

    const googlePlayConfigured = Boolean(
      process.env.GOOGLE_EMAIL?.trim() && process.env.GOOGLE_AAS_TOKEN?.trim(),
    );

    const enabledProviders = [...store.providers]
      .filter((p) => {
        if (p.id === 'gplaycli') return false;
        if (p.id === 'google-play' && !googlePlayConfigured) return false;
        return p.enabled;
      })
      .sort((a, b) => {
        if (a.id === 'aurora-dispenser' && b.id !== 'aurora-dispenser') return 1;
        if (b.id === 'aurora-dispenser' && a.id !== 'aurora-dispenser') return -1;
        return a.priority - b.priority;
      });

    if (enabledProviders.length === 0) {
      throw new Error('No download providers are currently enabled in Admin settings.');
    }

    const proxyUrl = resolveProxyUrlForCountry(params.country, store.proxies);
    const triedProviders: string[] = [];
    const providerErrors: string[] = [];

    for (const providerCfg of enabledProviders) {
      const provider = PROVIDERS_MAP[providerCfg.id];
      if (!provider) continue;

      triedProviders.push(provider.id);

      const budgetMs =
        provider.id === 'apkeep' || provider.id === 'google-play'
          ? 9 * 60_000
          : provider.id === 'aurora-dispenser'
            ? 10_000
            : 30_000;

      const timeoutLabelAr =
        provider.id === 'aurora-dispenser'
          ? 'مهلة 10 ثوانٍ'
          : provider.id === 'apkeep' || provider.id === 'google-play'
            ? 'مهلة نشاط 60ث / حد 8د'
            : 'مهلة 30 ثانية';
      const timeoutLabelEn =
        provider.id === 'aurora-dispenser'
          ? '10s timeout'
          : provider.id === 'apkeep' || provider.id === 'google-play'
            ? '60s stall / 8m cap'
            : '30s timeout';

      emitJobEvent(jobId, {
        jobId,
        packageId: params.packageId,
        status: 'fetching',
        percent: Math.min(80, 15 + triedProviders.length * 16),
        activeProvider: provider.id,
        triedProviders: [...triedProviders],
        messageAr: `جاري محاولة السحب عبر ${provider.name} (${timeoutLabelAr})...`,
        messageEn: `Attempting download via ${provider.name} (${timeoutLabelEn})...`,
      });

      const providerSubDir = resolveConfinedPath(workDir, provider.id);
      fs.mkdirSync(providerSubDir, { recursive: true });

      const controller = new AbortController();
      let timedOut = false;
      let timerId: ReturnType<typeof setTimeout> | undefined;

      const timeoutPromise = new Promise<{ success: false; error: string }>((resolve) => {
        timerId = setTimeout(() => {
          timedOut = true;
          controller.abort(new Error(`Provider exceeded ${Math.round(budgetMs / 1000)}s timeout`));
          resolve({
            success: false,
            error: `Timed out after ${Math.round(budgetMs / 1000)}s.`,
          });
        }, budgetMs);
      });

      let result;
      try {
        result = await Promise.race([
          provider.download({
            packageId: params.packageId,
            appTitle: params.appTitle,
            arch: params.arch,
            androidApi: params.androidApi,
            country: params.country,
            deviceProfileId: params.deviceProfileId,
            preferredFormat: params.preferredFormat,
            workDir: providerSubDir,
            proxyUrl,
            signal: controller.signal,
            onProgress: (percent, messageAr, messageEn) => {
              if (!timedOut) {
                emitJobEvent(jobId, {
                  jobId,
                  packageId: params.packageId,
                  status: 'fetching',
                  percent,
                  activeProvider: provider.id,
                  triedProviders: [...triedProviders],
                  messageAr,
                  messageEn,
                });
              }
            },
          }),
          timeoutPromise,
        ]);
      } catch (err) {
        result = {
          success: false as const,
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        if (timerId) clearTimeout(timerId);
      }

      if (result.success && result.filePath && result.filename) {
        const expectedArch = result.fallbackToArmv7 ? 'armeabi-v7a' : params.arch;

        emitJobEvent(jobId, {
          jobId,
          packageId: params.packageId,
          status: 'hashing',
          percent: 90,
          activeProvider: provider.id,
          triedProviders: [...triedProviders],
          messageAr: 'جاري تحليل الحزمة (adm-zip / AndroidManifest) ومطابقة الاسم والمعمارية...',
          messageEn: 'Analyzing package archive (AndroidManifest, SDKs, ABIs, SHA256)...',
        });

        const inspected = await inspectArchiveContents(result.filePath);
        const fileInfo = buildFileAnalysisMetadata({
          inspected,
          expectedPackageId: params.packageId,
          expectedArch,
        });

        // 1. Mandatory package name verification from extracted file metadata
        if (!fileInfo.packageMatched) {
          const pkgReason = `[PACKAGE MISMATCH] ${provider.name}: expected "${params.packageId}", got "${inspected.filePackageName || 'unknown'}"`;
          providerErrors.push(pkgReason);
          appendLog({
            level: 'warn',
            source: `provider:${provider.id}`,
            packageId: params.packageId,
            message: pkgReason,
          });
          continue;
        }

        // 2. Mandatory lib/ architecture verification
        const archCheck = await verifyArchiveArchitecture(result.filePath, expectedArch);
        if (!archCheck.valid || !fileInfo.archMatched) {
          const mismatchReason = `[ARCH MISMATCH] ${provider.name}: ${archCheck.reason || `requested ${expectedArch}, found [${fileInfo.libArchs.join(', ')}]`}`;
          providerErrors.push(mismatchReason);
          appendLog({
            level: 'warn',
            source: `provider:${provider.id}`,
            packageId: params.packageId,
            message: mismatchReason,
          });
          continue;
        }

        const resolvedVersion =
          sanitizeVersionForFilename(inspected.versionName) ||
          sanitizeVersionForFilename(result.versionName) ||
          null;
        const resolvedExtension = inspected.extension;
        const resolvedFormat = inspected.format;
        const isSplitArchive = inspected.isXapk || Boolean(result.isSplitArchive);

        const standardizedFilename = buildDownloadFilename({
          appTitle: inspected.fileAppName || params.appTitle,
          packageId: inspected.filePackageName || params.packageId,
          versionName: resolvedVersion,
          extension: resolvedExtension,
        });

        const certSha256 = await extractApkSigningCertSha256(result.filePath);
        const resolvedSource = result.sourceUsed || provider.id;

        const cachedEntry = await storeInCache({
          packageId: params.packageId,
          arch: params.arch,
          actualArch: expectedArch,
          androidApi: params.androidApi,
          preferredFormat: params.preferredFormat,
          format: resolvedFormat,
          sourceFilePath: result.filePath,
          filename: standardizedFilename,
          providerUsed: provider.id,
          sourceUsed: resolvedSource,
          versionName: resolvedVersion,
          certSha256,
          isSplitArchive,
          fallbackToArmv7: Boolean(result.fallbackToArmv7),
          fileInfo,
          includesObb: inspected.includesObb || Boolean(result.includesObb),
          splitCount: Math.max(inspected.splitCount, result.splitCount || 1),
        });

        store.stats.totalDownloads += 1;
        saveStore();

        appendLog({
          level: result.fallbackToArmv7 || isSplitArchive ? 'warn' : 'info',
          source: `download:${resolvedSource}`,
          packageId: params.packageId,
          message: `Requested arch: ${params.arch} | Downloaded arch: ${expectedArch} | Verified pkg: ${fileInfo.filePackageName} (v${fileInfo.versionName || '?'} / ${fileInfo.versionCode || '?'}) | Actual file: ${cachedEntry.filename} (${cachedEntry.format}, ${cachedEntry.sizeBytes} bytes)${result.fallbackToArmv7 ? ' [fallback armeabi-v7a for standard APK]' : ''}${isSplitArchive ? ' [split XAPK archive]' : ''}`,
        });

        appendDownloadLog({
          packageId: params.packageId,
          appTitle: inspected.fileAppName || params.appTitle,
          filename: cachedEntry.filename,
          format: cachedEntry.format,
          sizeBytes: cachedEntry.sizeBytes,
          requestedArch: params.arch,
          actualArch: expectedArch,
          versionName: resolvedVersion,
          providerUsed: cachedEntry.providerUsed,
          sourceUsed: resolvedSource,
          fromCache: false,
        });

        emitJobEvent(jobId, {
          jobId,
          packageId: params.packageId,
          status: 'completed',
          percent: 100,
          activeProvider: provider.id,
          triedProviders: [...triedProviders],
          messageAr: `اكتمل التجهيز والتحقق عبر ${resolvedSource} بنجاح.`,
          messageEn: `Package prepared & verified via ${resolvedSource}.`,
          result: {
            cacheKey: cachedEntry.cacheKey,
            downloadUrl: `/api/download/file/${cachedEntry.cacheKey}`,
            filename: cachedEntry.filename,
            sizeBytes: cachedEntry.sizeBytes,
            sha256: cachedEntry.sha256,
            certSha256: cachedEntry.certSha256 ?? null,
            format: cachedEntry.format,
            providerUsed: cachedEntry.providerUsed,
            sourceUsed: cachedEntry.sourceUsed || resolvedSource,
            versionName: resolvedVersion,
            requestedArch: params.arch,
            actualArch: expectedArch,
            preferredFormat: params.preferredFormat,
            isSplitArchive,
            fallbackToArmv7: Boolean(result.fallbackToArmv7),
            fileInfo,
            fromCache: false,
            expiresAt: cachedEntry.expiresAt,
            includesObb: cachedEntry.includesObb,
            splitCount: cachedEntry.splitCount,
          },
        });

        scheduleJobCleanup(jobId);
        return;
      }

      const rawErr = summarizeSingleLineError(result.error || 'Unknown provider failure');
      const categoryTag = timedOut ? `[TIMEOUT ${Math.round(budgetMs / 1000)}s]` : '[FAILED]';
      const formattedReason = `${categoryTag} ${provider.name}: ${rawErr}`;
      providerErrors.push(formattedReason);

      appendLog({
        level: timedOut ? 'error' : 'warn',
        source: `provider:${provider.id}`,
        packageId: params.packageId,
        message: formattedReason,
      });
    }

    // All enabled providers failed
    const summaryError = providerErrors.join(' | ');
    appendLog({
      level: 'error',
      source: 'download-pipeline',
      packageId: params.packageId,
      message: `All enabled providers failed for ${params.packageId} — ${summaryError}`,
    });

    emitJobEvent(jobId, {
      jobId,
      packageId: params.packageId,
      status: 'failed',
      percent: 100,
      triedProviders,
      messageAr: 'تعذّر التحميل المباشر، حمّل من هذه المصادر',
      messageEn: 'Direct download failed, download from these sources',
      errorCode: 'PROVIDERS_EXHAUSTED',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    appendLog({
      level: 'error',
      source: 'download-pipeline',
      packageId: params.packageId,
      message: msg,
    });
    emitJobEvent(jobId, {
      jobId,
      packageId: params.packageId,
      status: 'failed',
      percent: 100,
      triedProviders: [],
      messageAr: 'حدث خطأ أثناء معالجة الطلب.',
      messageEn: 'An error occurred while processing the download.',
      errorCode: 'PIPELINE_ERROR',
      errorDetails: msg,
    });
  } finally {
    if (workDir && fs.existsSync(workDir)) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
    scheduleJobCleanup(jobId);
  }
}
