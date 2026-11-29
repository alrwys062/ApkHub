import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ArchType, DownloadJobEvent, PackageFormat } from '../../shared/types.ts';
import { buildDownloadFilename, sanitizeVersionForFilename } from '../../shared/filename.ts';
import { appendDownloadLog, appendLog, getStore, saveStore } from '../utils/store.ts';
import {
  cleanupTempDir,
  ensureDiskSpaceAndCleanup,
  findValidCacheEntry,
  getCacheEntryByKey,
  storeInCache,
} from '../utils/cache.ts';
import { PROVIDERS_MAP } from '../providers/registry.ts';
import {
  buildFileAnalysisMetadata,
  evaluateArchiveArchitecture,
  extractApkSigningCertSha256,
  inspectArchiveContents,
  summarizeSingleLineError,
} from '../utils/bundler.ts';
import { getApkeepMaxDurationMs } from '../utils/apkeepRunner.ts';
import { saveLastRejectedFile } from '../utils/rejectedFile.ts';
import {
  checkRequiredDiskSpace,
  getMaxPackageBytes,
  getTmpBaseDir,
  type DiskSpaceCheckResult,
} from '../utils/storageConfig.ts';
import { FileTooLargeError } from '../utils/streaming.ts';
import { resolveConfinedPath, resolveProxyUrlForCountry } from '../utils/validation.ts';

const SLOW_SPEED_THRESHOLD_BYTES = 1024 * 1024; // 1 MB/s
const SLOW_DURATION_MS = 30_000; // 30 seconds

export interface StartDownloadParams {
  packageId: string;
  appTitle: string;
  arch: ArchType;
  androidApi: number;
  country: string;
  deviceProfileId: string;
  preferredFormat: PackageFormat;
  estimatedSizeBytes?: number | null;
}

interface JobRecord {
  latestEvent: DownloadJobEvent;
  emitter: EventEmitter;
}

const jobs = new Map<string, JobRecord>();
const activeControllers = new Map<string, AbortController>();
const cancelledJobs = new Set<string>();
let activeJobId: string | null = null;
const jobQueue: Array<{ jobId: string; params: StartDownloadParams }> = [];

function formatMemMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

function logStageMemory(
  stage: 'checking-cache' | 'fetching' | 'analyzing' | 'caching',
  phase: 'start' | 'end',
  packageId: string,
  jobId: string,
): void {
  const mem = process.memoryUsage();
  appendLog({
    level: 'info',
    source: `memory:${stage}:${phase}`,
    packageId,
    message: `Job ${jobId.slice(0, 8)} [${stage}:${phase}] RAM rss=${formatMemMb(mem.rss)}MB heapUsed=${formatMemMb(mem.heapUsed)}/${formatMemMb(mem.heapTotal)}MB external=${formatMemMb(mem.external)}MB`,
  });
}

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

function refreshQueuedPositions(): void {
  jobQueue.forEach((queued, idx) => {
    const rec = jobs.get(queued.jobId);
    if (!rec || rec.latestEvent.status !== 'queued') return;
    const pos = idx + (activeJobId ? 2 : 1);
    if (rec.latestEvent.queuePosition === pos) return;
    emitJobEvent(queued.jobId, {
      ...rec.latestEvent,
      queuePosition: pos,
      messageAr: `في الانتظار (الترتيب #${pos} في الطابور)...`,
      messageEn: `Waiting in queue (position #${pos})...`,
    });
  });
}

function getActiveAndQueuedJobIds(extraJobId?: string): Set<string> {
  const ids = new Set<string>();
  if (activeJobId) ids.add(activeJobId);
  if (extraJobId) ids.add(extraJobId);
  for (const item of jobQueue) {
    ids.add(item.jobId);
  }
  return ids;
}

export async function checkDiskSpaceForDownload(
  estimatedSizeBytes?: number | null,
): Promise<DiskSpaceCheckResult> {
  const activeJobIds = getActiveAndQueuedJobIds();
  const requiredBytes =
    typeof estimatedSizeBytes === 'number' && Number.isFinite(estimatedSizeBytes) && estimatedSizeBytes > 0
      ? Math.ceil(estimatedSizeBytes * 2)
      : 0;
  await ensureDiskSpaceAndCleanup({ activeJobIds, requiredBytes });
  return checkRequiredDiskSpace(estimatedSizeBytes);
}

export function buildInsufficientDiskJobEvent(
  packageId: string,
  diskCheck: DiskSpaceCheckResult,
  jobId: string = crypto.randomUUID(),
  startedAt = new Date().toISOString(),
): DownloadJobEvent {
  return {
    jobId,
    packageId,
    status: 'failed',
    percent: 0,
    downloadedBytes: 0,
    totalBytes: null,
    startedAt,
    stageLabelAr: 'مساحة غير كافية',
    stageLabelEn: 'Insufficient disk',
    triedProviders: [],
    errorCode: 'INSUFFICIENT_DISK_SPACE',
    errorDetails: `Free disk space ${diskCheck.freeMb} MB <= required ${diskCheck.requiredMb} MB`,
    messageAr: `المساحة الحرة على الخادم غير كافية (${diskCheck.freeMb} MB متاح، والمطلوب أكثر من ${diskCheck.requiredMb} MB). حمّل مباشرة من المصادر البديلة أدناه.`,
    messageEn: `Insufficient free disk space on server (${diskCheck.freeMb} MB free, requires > ${diskCheck.requiredMb} MB). Download directly from the alternative sources below.`,
  };
}

async function drainQueue(): Promise<void> {
  if (activeJobId !== null) return;
  const next = jobQueue.shift();
  if (!next) return;

  activeJobId = next.jobId;
  refreshQueuedPositions();

  cleanupTempDir(getActiveAndQueuedJobIds(next.jobId));

  try {
    await runPipeline(next.jobId, next.params);
  } finally {
    activeJobId = null;
    cleanupTempDir(getActiveAndQueuedJobIds());
    void drainQueue();
  }
}

export function startDownloadJob(params: StartDownloadParams): DownloadJobEvent {
  const jobId = crypto.randomUUID();
  const queuePosition = (activeJobId ? 1 : 0) + jobQueue.length + 1;
  const isWaitingBehindActive = activeJobId !== null || jobQueue.length > 0;

  const initialEvent: DownloadJobEvent = {
    jobId,
    packageId: params.packageId,
    status: 'queued',
    percent: 0,
    downloadedBytes: 0,
    totalBytes: null,
    stageLabelAr: 'في الانتظار',
    stageLabelEn: 'Queued',
    queuePosition,
    triedProviders: [],
    messageAr: isWaitingBehindActive
      ? `في الانتظار (الترتيب #${queuePosition} — يتم تنفيذ مهمة واحدة فقط في كل وقت)...`
      : 'في الانتظار لبدء التجهيز...',
    messageEn: isWaitingBehindActive
      ? `Waiting in queue (position #${queuePosition} — single active job at a time)...`
      : 'Queued to start preparation...',
  };

  const emitter = new EventEmitter();
  jobs.set(jobId, { latestEvent: initialEvent, emitter });
  jobQueue.push({ jobId, params });

  // Trigger single-concurrency queue drain without blocking HTTP response
  void drainQueue();

  return initialEvent;
}

export function cancelDownloadJob(jobId: string): {
  cancelled: boolean;
  event?: DownloadJobEvent;
} {
  const record = jobs.get(jobId);
  if (!record) {
    return { cancelled: false };
  }

  cancelledJobs.add(jobId);

  const queuedIdx = jobQueue.findIndex((item) => item.jobId === jobId);
  if (queuedIdx !== -1) {
    jobQueue.splice(queuedIdx, 1);
    refreshQueuedPositions();
  }

  const controller = activeControllers.get(jobId);
  if (controller && !controller.signal.aborted) {
    controller.abort(new Error('Download cancelled by user'));
  }
  activeControllers.delete(jobId);

  try {
    const jobTmpDir = resolveConfinedPath(getTmpBaseDir(), jobId);
    if (fs.existsSync(jobTmpDir)) {
      fs.rmSync(jobTmpDir, { recursive: true, force: true });
    }
  } catch {
    // ignore temp cleanup failure
  }

  if (record.latestEvent.status !== 'completed' && record.latestEvent.status !== 'failed') {
    emitJobEvent(jobId, {
      ...record.latestEvent,
      status: 'failed',
      percent: 0,
      speedBytesPerSec: 0,
      stageLabelAr: 'ملغى',
      stageLabelEn: 'Cancelled',
      errorCode: 'CANCELLED',
      messageAr: 'تم إلغاء التحميل وتنظيف الملفات المؤقتة.',
      messageEn: 'Download cancelled and temporary files cleaned up.',
    });
  }

  appendLog({
    level: 'info',
    source: 'download-pipeline',
    packageId: record.latestEvent.packageId,
    message: `Job ${jobId.slice(0, 8)} cancelled by user.`,
  });

  scheduleJobCleanup(jobId);
  return { cancelled: true, event: jobs.get(jobId)?.latestEvent };
}

async function runPipeline(jobId: string, params: StartDownloadParams): Promise<void> {
  if (cancelledJobs.has(jobId)) {
    cancelledJobs.delete(jobId);
    return;
  }

  const pipelineStartMs = Date.now();
  const store = getStore();
  const startedAt = new Date().toISOString();
  let workDir = '';

  try {
    // 1. Check 24h Cache first
    logStageMemory('checking-cache', 'start', params.packageId, jobId);
    emitJobEvent(jobId, {
      jobId,
      packageId: params.packageId,
      status: 'checking-cache',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: null,
      startedAt,
      stageLabelAr: 'التحقق من الكاش',
      stageLabelEn: 'Checking cache',
      triedProviders: [],
      messageAr: 'جاري التحقق من ذاكرة التخزين المؤقت (24 ساعة)...',
      messageEn: 'Checking 24-hour file cache...',
    });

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
          logStageMemory('analyzing', 'start', params.packageId, jobId);
          const inspectedCached = await inspectArchiveContents(diskEntry.filePath);
          fileInfo = buildFileAnalysisMetadata({
            inspected: inspectedCached,
            expectedPackageId: params.packageId,
            expectedArch: actualArch,
          });
          logStageMemory('analyzing', 'end', params.packageId, jobId);
        }
      }

      logStageMemory('checking-cache', 'end', params.packageId, jobId);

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
        durationMs: Math.max(1, Date.now() - pipelineStartMs),
      });

      emitJobEvent(jobId, {
        jobId,
        packageId: params.packageId,
        status: 'completed',
        percent: 100,
        downloadedBytes: cached.sizeBytes,
        totalBytes: cached.sizeBytes,
        startedAt,
        stageLabelAr: 'جاهز',
        stageLabelEn: 'Ready',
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
          archWarningAr: cached.archWarningAr ?? null,
          archWarningEn: cached.archWarningEn ?? null,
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

    logStageMemory('checking-cache', 'end', params.packageId, jobId);

    // 1.5 Pre-flight fs.statfs disk space check after auto-cleanup
    const diskCheck = await checkDiskSpaceForDownload(params.estimatedSizeBytes);
    if (!diskCheck.ok) {
      appendLog({
        level: 'warn',
        source: 'disk-space',
        packageId: params.packageId,
        message: `Blocked download start for ${params.packageId}: free disk ${diskCheck.freeMb} MB <= required ${diskCheck.requiredMb} MB.`,
      });
      emitJobEvent(jobId, buildInsufficientDiskJobEvent(params.packageId, diskCheck, jobId, startedAt));
      scheduleJobCleanup(jobId);
      return;
    }

    // 2. Prepare confined working directory inside TMP_DIR
    const tmpBaseDir = getTmpBaseDir();
    workDir = resolveConfinedPath(tmpBaseDir, jobId);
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
    let onlyNonArmAbis: string[] = [];
    const maxPackageBytes = getMaxPackageBytes();
    const maxLimitMb = Math.round(maxPackageBytes / (1024 * 1024));
    const apkeepCapMs = getApkeepMaxDurationMs();
    const apkeepCapMin = Math.round(apkeepCapMs / 60_000);

    let slowSpeedSinceAt: number | null = null;
    let slowDownloadWarning = false;
    let slowReason: 'slow_speed' | undefined = undefined;
    let lastStalledNoticeAr: string | undefined;
    let lastStalledNoticeEn: string | undefined;

    logStageMemory('fetching', 'start', params.packageId, jobId);
    const fetchStartMs = Date.now();

    for (const providerCfg of enabledProviders) {
      if (cancelledJobs.has(jobId)) {
        return;
      }

      const provider = PROVIDERS_MAP[providerCfg.id];
      if (!provider) continue;

      triedProviders.push(provider.id);
      slowSpeedSinceAt = null;

      const budgetMs =
        provider.id === 'apkeep' || provider.id === 'google-play'
          ? apkeepCapMs + 60_000
          : provider.id === 'aurora-dispenser'
            ? 10_000
            : Math.max(30_000, apkeepCapMs);

      const timeoutLabelAr =
        provider.id === 'aurora-dispenser'
          ? 'مهلة 10 ثوانٍ'
          : provider.id === 'apkeep' || provider.id === 'google-play'
            ? `مهلة نشاط 60ث / حد ${apkeepCapMin}د`
            : 'مهلة 30 ثانية';
      const timeoutLabelEn =
        provider.id === 'aurora-dispenser'
          ? '10s timeout'
          : provider.id === 'apkeep' || provider.id === 'google-play'
            ? `60s stall / ${apkeepCapMin}m cap`
            : '30s timeout';

      emitJobEvent(jobId, {
        jobId,
        packageId: params.packageId,
        status: 'fetching',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: null,
        isEstimatedTotal: false,
        speedBytesPerSec: 0,
        startedAt,
        slowDownloadWarning,
        slowReason,
        stalledProviderNoticeAr: lastStalledNoticeAr,
        stalledProviderNoticeEn: lastStalledNoticeEn,
        stageLabelAr: 'جلب',
        stageLabelEn: 'Fetching',
        activeProvider: provider.id,
        triedProviders: [...triedProviders],
        messageAr: `جلب عبر ${provider.name} (${timeoutLabelAr})...`,
        messageEn: `Fetching via ${provider.name} (${timeoutLabelEn})...`,
      });

      const providerSubDir = resolveConfinedPath(workDir, provider.id);
      fs.mkdirSync(providerSubDir, { recursive: true });

      const controller = new AbortController();
      activeControllers.set(jobId, controller);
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
            onProgress: (_percent, messageAr, messageEn, metrics) => {
              if (timedOut || cancelledJobs.has(jobId)) return;

              const downloadedBytes = metrics?.downloadedBytes ?? 0;
              const upstreamTotal =
                metrics?.totalBytes && metrics.totalBytes > 0 ? metrics.totalBytes : null;
              const speed = metrics?.speedBytesPerSec;

              const computedPercent = upstreamTotal
                ? Math.min(99, Math.max(0, Math.round((downloadedBytes / upstreamTotal) * 100)))
                : 0;

              const nowMs = Date.now();
              if (typeof speed === 'number' && downloadedBytes > 0) {
                if (speed < SLOW_SPEED_THRESHOLD_BYTES) {
                  if (slowSpeedSinceAt === null) {
                    slowSpeedSinceAt = nowMs;
                  } else if (nowMs - slowSpeedSinceAt >= SLOW_DURATION_MS) {
                    slowDownloadWarning = true;
                    slowReason = 'slow_speed';
                  }
                } else {
                  slowSpeedSinceAt = null;
                }
              }

              emitJobEvent(jobId, {
                jobId,
                packageId: params.packageId,
                status: 'fetching',
                percent: computedPercent,
                downloadedBytes,
                totalBytes: upstreamTotal,
                isEstimatedTotal: false,
                speedBytesPerSec: speed,
                startedAt,
                slowDownloadWarning,
                slowReason,
                stalledProviderNoticeAr: lastStalledNoticeAr,
                stalledProviderNoticeEn: lastStalledNoticeEn,
                stageLabelAr: 'جلب',
                stageLabelEn: 'Fetching',
                activeProvider: provider.id,
                triedProviders: [...triedProviders],
                messageAr,
                messageEn,
              });
            },
          }),
          timeoutPromise,
        ]);
      } catch (err) {
        if (err instanceof FileTooLargeError) {
          result = {
            success: false as const,
            fileTooLarge: true,
            error: err.message,
          };
        } else {
          result = {
            success: false as const,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      } finally {
        if (timerId) clearTimeout(timerId);
        activeControllers.delete(jobId);
      }

      if (cancelledJobs.has(jobId)) {
        return;
      }

      if ('fileTooLarge' in result && result.fileTooLarge) {
        logStageMemory('fetching', 'end', params.packageId, jobId);
        const rejectMsg = summarizeSingleLineError(
          result.error || `Package exceeds ${maxLimitMb} MB limit`,
        );
        appendLog({
          level: 'warn',
          source: `provider:${provider.id}`,
          packageId: params.packageId,
          message: `[TOO LARGE >${maxLimitMb}MB] ${provider.name}: ${rejectMsg}`,
        });
        emitJobEvent(jobId, {
          jobId,
          packageId: params.packageId,
          status: 'failed',
          percent: 0,
          stageLabelAr: 'فشل',
          stageLabelEn: 'Failed',
          activeProvider: provider.id,
          triedProviders: [...triedProviders],
          messageAr: `حجم الملف يتجاوز الحد الأقصى المسموح به (${maxLimitMb} MB). حمّل التطبيق من أحد المصادر البديلة أدناه.`,
          messageEn: `File size exceeds the ${maxLimitMb} MB server limit. Please download from one of the alternative sources below.`,
          errorCode: 'FILE_TOO_LARGE',
          errorDetails: rejectMsg,
        });
        scheduleJobCleanup(jobId);
        return;
      }

      if (result.success && result.filePath && result.filename) {
        logStageMemory('fetching', 'end', params.packageId, jobId);

        const fileStat = fs.statSync(result.filePath);
        if (fileStat.size > maxPackageBytes) {
          const tooLargeErr = new FileTooLargeError(fileStat.size, maxPackageBytes);
          try {
            fs.rmSync(providerSubDir, { recursive: true, force: true });
          } catch {
            // ignore cleanup failure
          }
          appendLog({
            level: 'warn',
            source: `provider:${provider.id}`,
            packageId: params.packageId,
            message: `[TOO LARGE >${maxLimitMb}MB] ${provider.name}: ${tooLargeErr.message}`,
          });
          emitJobEvent(jobId, {
            jobId,
            packageId: params.packageId,
            status: 'failed',
            percent: 0,
            stageLabelAr: 'فشل',
            stageLabelEn: 'Failed',
            activeProvider: provider.id,
            triedProviders: [...triedProviders],
            messageAr: `حجم الملف يتجاوز الحد الأقصى المسموح به (${maxLimitMb} MB). حمّل التطبيق من أحد المصادر البديلة أدناه.`,
            messageEn: `File size exceeds the ${maxLimitMb} MB server limit. Please download from one of the alternative sources below.`,
            errorCode: 'FILE_TOO_LARGE',
            errorDetails: tooLargeErr.message,
          });
          scheduleJobCleanup(jobId);
          return;
        }

        const expectedArch = result.actualArch || params.arch;

        // Reject zero-byte file
        if (fileStat.size === 0) {
          const zeroReason = `[ZERO SIZE] ${provider.name}: Downloaded file has 0 bytes`;
          providerErrors.push(zeroReason);
          await saveLastRejectedFile({
            sourceFilePath: result.filePath,
            filename: result.filename,
            packageId: params.packageId,
            reason: zeroReason,
            source: provider.id,
          });
          appendLog({
            level: 'warn',
            source: `provider:${provider.id}`,
            packageId: params.packageId,
            message: zeroReason,
          });
          continue;
        }

        logStageMemory('analyzing', 'start', params.packageId, jobId);
        emitJobEvent(jobId, {
          jobId,
          packageId: params.packageId,
          status: 'hashing',
          percent: 100,
          downloadedBytes: fileStat.size,
          totalBytes: fileStat.size,
          startedAt,
          slowDownloadWarning,
          slowReason,
          stageLabelAr: 'تحليل',
          stageLabelEn: 'Analyzing',
          activeProvider: provider.id,
          triedProviders: [...triedProviders],
          messageAr: 'تحليل الحزمة من القرص (yauzl / AndroidManifest / SHA-256)...',
          messageEn: 'Analyzing archive from disk (yauzl, AndroidManifest, ABIs, cert)...',
        });

        const inspected = await inspectArchiveContents(result.filePath);

        // 1. Reject corrupt / invalid ZIP
        if (!inspected.isValidZip) {
          logStageMemory('analyzing', 'end', params.packageId, jobId);
          const corruptReason = `[CORRUPT ZIP] ${provider.name}: ${inspected.zipError || 'Unreadable APK/XAPK ZIP archive'}`;
          providerErrors.push(corruptReason);
          await saveLastRejectedFile({
            sourceFilePath: result.filePath,
            filename: result.filename,
            packageId: params.packageId,
            reason: corruptReason,
            source: provider.id,
          });
          appendLog({
            level: 'warn',
            source: `provider:${provider.id}`,
            packageId: params.packageId,
            message: corruptReason,
          });
          continue;
        }

        const fileInfo = buildFileAnalysisMetadata({
          inspected,
          expectedPackageId: params.packageId,
          expectedArch,
        });

        // 2. Reject package mismatch
        if (!fileInfo.packageMatched) {
          logStageMemory('analyzing', 'end', params.packageId, jobId);
          const pkgReason = `[PACKAGE MISMATCH] ${provider.name}: expected "${params.packageId}", got "${inspected.filePackageName || 'unknown'}"`;
          providerErrors.push(pkgReason);
          await saveLastRejectedFile({
            sourceFilePath: result.filePath,
            filename: result.filename,
            packageId: params.packageId,
            reason: pkgReason,
            source: provider.id,
            libArchs: inspected.libArchs,
          });
          appendLog({
            level: 'warn',
            source: `provider:${provider.id}`,
            packageId: params.packageId,
            message: pkgReason,
          });
          continue;
        }

        // 3. Evaluate lib/ architectures: reject ONLY if zero ARM architectures exist
        const archEval = await evaluateArchiveArchitecture(result.filePath, params.arch);
        if (!archEval.acceptable || !archEval.hasAnyArm) {
          logStageMemory('analyzing', 'end', params.packageId, jobId);
          const mismatchReason = `[NON-ARM ONLY] ${provider.name}: ${archEval.reason || `found [${archEval.foundAbis.join(', ')}]`}`;
          if (archEval.foundAbis.length > 0) {
            onlyNonArmAbis = archEval.foundAbis;
          }
          providerErrors.push(mismatchReason);
          await saveLastRejectedFile({
            sourceFilePath: result.filePath,
            filename: result.filename,
            packageId: params.packageId,
            reason: mismatchReason,
            source: provider.id,
            libArchs: archEval.foundAbis,
          });
          appendLog({
            level: 'warn',
            source: `provider:${provider.id}`,
            packageId: params.packageId,
            message: mismatchReason,
          });
          continue;
        }

        const archWarningAr = result.archWarningAr ?? archEval.archWarningAr ?? null;
        const archWarningEn = result.archWarningEn ?? archEval.archWarningEn ?? null;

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
        logStageMemory('analyzing', 'end', params.packageId, jobId);

        const resolvedSource = result.sourceUsed || provider.id;

        logStageMemory('caching', 'start', params.packageId, jobId);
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
          archWarningAr,
          archWarningEn,
          fileInfo,
          includesObb: inspected.includesObb || Boolean(result.includesObb),
          splitCount: Math.max(inspected.splitCount, result.splitCount || 1),
        });
        logStageMemory('caching', 'end', params.packageId, jobId);

        store.stats.totalDownloads += 1;
        saveStore();

        const durationMs = Math.max(1, Date.now() - fetchStartMs);
        const avgSpeedBytesPerSec = Math.round(cachedEntry.sizeBytes / (durationMs / 1000));
        const sizeMbStr = (cachedEntry.sizeBytes / (1024 * 1024)).toFixed(2);
        const durationSecStr = (durationMs / 1000).toFixed(1);
        const avgSpeedMbStr = (avgSpeedBytesPerSec / (1024 * 1024)).toFixed(2);

        appendLog({
          level: archWarningEn || isSplitArchive ? 'warn' : 'info',
          source: `download:${resolvedSource}`,
          packageId: params.packageId,
          message: `Requested arch: ${params.arch} | File libArchs: [${archEval.foundAbis.join(', ') || 'none (no lib/)'}] | Verified pkg: ${fileInfo.filePackageName} (v${fileInfo.versionName || '?'} / ${fileInfo.versionCode || '?'}) | Final file: ${cachedEntry.filename} (${cachedEntry.format}, ${sizeMbStr} MB in ${durationSecStr}s @ ${avgSpeedMbStr} MB/s)${archWarningEn ? ` | Warning: ${archWarningEn}` : ''}${isSplitArchive ? ' [split XAPK archive]' : ''}`,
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
          durationMs,
          avgSpeedBytesPerSec,
        });

        emitJobEvent(jobId, {
          jobId,
          packageId: params.packageId,
          status: 'completed',
          percent: 100,
          downloadedBytes: cachedEntry.sizeBytes,
          totalBytes: cachedEntry.sizeBytes,
          startedAt,
          stageLabelAr: 'جاهز',
          stageLabelEn: 'Ready',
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
            archWarningAr,
            archWarningEn,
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

      if ('onlyAvailableArchs' in result && Array.isArray(result.onlyAvailableArchs) && result.onlyAvailableArchs.length > 0) {
        onlyNonArmAbis = result.onlyAvailableArchs;
      }

      const rawErr = summarizeSingleLineError(result.error || 'Unknown provider failure');
      const isStalled =
        ('stallTimedOut' in result && Boolean(result.stallTimedOut)) || /Stalled:/i.test(rawErr);
      if (isStalled) {
        lastStalledNoticeAr = `توقّف المصدر (${provider.name}) لمدة 60 ثانية — تم اعتباره فاشلاً والانتقال للمصدر التالي.`;
        lastStalledNoticeEn = `Source (${provider.name}) stalled for 60 seconds — marked failed and switching to next source.`;
      }

      const categoryTag = isStalled
        ? '[STALL 60s]'
        : timedOut
          ? `[TIMEOUT ${Math.round(budgetMs / 1000)}s]`
          : '[FAILED]';
      const formattedReason = `${categoryTag} ${provider.name}: ${rawErr}`;
      providerErrors.push(formattedReason);

      appendLog({
        level: timedOut || isStalled ? 'error' : 'warn',
        source: `provider:${provider.id}`,
        packageId: params.packageId,
        message: formattedReason,
      });
    }

    logStageMemory('fetching', 'end', params.packageId, jobId);

    if (cancelledJobs.has(jobId)) {
      return;
    }

    // All enabled providers failed
    const summaryError = providerErrors.join(' | ');
    appendLog({
      level: 'error',
      source: 'download-pipeline',
      packageId: params.packageId,
      message: `All enabled providers failed for ${params.packageId} — ${summaryError}`,
    });

    const archUnavailableText = onlyNonArmAbis.length > 0 ? onlyNonArmAbis.join(', ') : '';

    emitJobEvent(jobId, {
      jobId,
      packageId: params.packageId,
      status: 'failed',
      percent: 0,
      startedAt,
      stalledProviderNoticeAr: lastStalledNoticeAr,
      stalledProviderNoticeEn: lastStalledNoticeEn,
      stageLabelAr: 'فشل',
      stageLabelEn: 'Failed',
      triedProviders,
      messageAr: archUnavailableText
        ? `المتوفر على هذا المصدر لمعمارية ${archUnavailableText} فقط`
        : 'تعذّر التحميل المباشر، حمّل من هذه المصادر',
      messageEn: archUnavailableText
        ? `Available on this source for architecture ${archUnavailableText} only`
        : 'Direct download failed, download from these sources',
      errorCode: archUnavailableText ? 'ARCH_UNAVAILABLE_ON_SOURCE' : 'PROVIDERS_EXHAUSTED',
    });
  } catch (err) {
    if (cancelledJobs.has(jobId)) {
      return;
    }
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
      percent: 0,
      startedAt,
      stageLabelAr: 'فشل',
      stageLabelEn: 'Failed',
      triedProviders: [],
      messageAr: 'حدث خطأ أثناء معالجة الطلب.',
      messageEn: 'An error occurred while processing the download.',
      errorCode: 'PIPELINE_ERROR',
      errorDetails: msg,
    });
  } finally {
    activeControllers.delete(jobId);
    cancelledJobs.delete(jobId);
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
