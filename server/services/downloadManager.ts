import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ArchType, DownloadJobEvent, PackageFormat } from '../../shared/types.ts';
import { appendLog, getStore, saveStore } from '../utils/store.ts';
import { findValidCacheEntry, storeInCache } from '../utils/cache.ts';
import { PROVIDERS_MAP } from '../providers/registry.ts';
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

      emitJobEvent(jobId, {
        jobId,
        packageId: params.packageId,
        status: 'completed',
        percent: 100,
        activeProvider: cached.providerUsed,
        triedProviders: [cached.providerUsed],
        messageAr: 'تم العثور على الملف في الكاش (24 ساعة) والتحقق من SHA256 بنجاح.',
        messageEn: 'Served from 24h cache with verified SHA256 checksum.',
        result: {
          cacheKey: cached.cacheKey,
          downloadUrl: `/api/download/file/${cached.cacheKey}`,
          filename: cached.filename,
          sizeBytes: cached.sizeBytes,
          sha256: cached.sha256,
          format: cached.format,
          providerUsed: cached.providerUsed,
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

    const enabledProviders = [...store.providers]
      .filter((p) => p.enabled)
      .sort((a, b) => a.priority - b.priority);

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

      emitJobEvent(jobId, {
        jobId,
        packageId: params.packageId,
        status: 'fetching',
        percent: Math.min(80, 15 + triedProviders.length * 16),
        activeProvider: provider.id,
        triedProviders: [...triedProviders],
        messageAr: `جاري محاولة السحب عبر ${provider.name}...`,
        messageEn: `Attempting download via ${provider.name}...`,
      });

      const providerSubDir = resolveConfinedPath(workDir, provider.id);
      fs.mkdirSync(providerSubDir, { recursive: true });

      const result = await provider.download({
        packageId: params.packageId,
        appTitle: params.appTitle,
        arch: params.arch,
        androidApi: params.androidApi,
        country: params.country,
        deviceProfileId: params.deviceProfileId,
        preferredFormat: params.preferredFormat,
        workDir: providerSubDir,
        proxyUrl,
        onProgress: (percent, messageAr, messageEn) => {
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
        },
      });

      if (result.success && result.filePath && result.filename) {
        emitJobEvent(jobId, {
          jobId,
          packageId: params.packageId,
          status: 'hashing',
          percent: 92,
          activeProvider: provider.id,
          triedProviders: [...triedProviders],
          messageAr: 'جاري حساب البصمة SHA256 وحفظ الملف في الكاش...',
          messageEn: 'Calculating SHA256 checksum & caching for 24 hours...',
        });

        const cachedEntry = await storeInCache({
          packageId: params.packageId,
          arch: params.arch,
          androidApi: params.androidApi,
          format: result.format || 'APK',
          sourceFilePath: result.filePath,
          filename: result.filename,
          providerUsed: provider.id,
          includesObb: Boolean(result.includesObb),
          splitCount: result.splitCount || 1,
        });

        store.stats.totalDownloads += 1;
        saveStore();

        emitJobEvent(jobId, {
          jobId,
          packageId: params.packageId,
          status: 'completed',
          percent: 100,
          activeProvider: provider.id,
          triedProviders: [...triedProviders],
          messageAr: `اكتمل التجهيز عبر ${provider.name} بنجاح.`,
          messageEn: `Package ready via ${provider.name} with verified SHA256.`,
          result: {
            cacheKey: cachedEntry.cacheKey,
            downloadUrl: `/api/download/file/${cachedEntry.cacheKey}`,
            filename: cachedEntry.filename,
            sizeBytes: cachedEntry.sizeBytes,
            sha256: cachedEntry.sha256,
            format: cachedEntry.format,
            providerUsed: cachedEntry.providerUsed,
            fromCache: false,
            expiresAt: cachedEntry.expiresAt,
            includesObb: cachedEntry.includesObb,
            splitCount: cachedEntry.splitCount,
          },
        });

        scheduleJobCleanup(jobId);
        return;
      }

      const errMsg = result.error || 'Unknown provider failure';
      providerErrors.push(`${provider.id}: ${errMsg}`);
      appendLog({
        level: 'warn',
        source: `provider:${provider.id}`,
        packageId: params.packageId,
        message: errMsg,
      });
    }

    // All enabled providers failed
    const summaryError = providerErrors.join(' | ');
    appendLog({
      level: 'error',
      source: 'download-pipeline',
      packageId: params.packageId,
      message: `All enabled providers failed: ${summaryError}`,
    });

    emitJobEvent(jobId, {
      jobId,
      packageId: params.packageId,
      status: 'failed',
      percent: 100,
      triedProviders,
      messageAr:
        'تعذّر السحب المباشر من الخوادم الحالية. استخدم زر "افتح في Aurora Store" أو أحد المصادر البديلة الـ 12 بالأسفل.',
      messageEn:
        'Direct server fallback exhausted. Please use "Open in Aurora Store" or one of the 12 Alternative Sources below.',
      errorCode: 'PROVIDERS_EXHAUSTED',
      errorDetails: summaryError,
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
