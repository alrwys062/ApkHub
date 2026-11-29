import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Flag,
  HardDrive,
  Package,
  ShieldCheck,
  Smartphone,
  Star,
  X,
} from 'lucide-react';
import type {
  AppMetadata,
  AppSearchResultItem,
  ArchType,
  DownloadJobEvent,
  PackageFormat,
} from '../../shared/types';
import {
  ALTERNATIVE_SOURCES,
  TOP_FALLBACK_SOURCE_IDS,
  buildAlternativeSourceUrl,
} from '../../shared/alternativeSources';
import { buildDownloadFilename } from '../../shared/filename';
import { ANDROID_VERSIONS } from '../../shared/deviceProfiles';
import type { Lang } from '../i18n/translations';
import { TRANSLATIONS } from '../i18n/translations';
import {
  buildAuroraAndroidIntentUrl,
  buildAuroraMarketUrl,
  formatBytes,
} from '../utils/packageParser';
import { TurnstileWidget } from './TurnstileWidget';

interface AppResultCardProps {
  lang: Lang;
  app: AppMetadata | null;
  loading: boolean;
  error: string | null;
  searchLoading?: boolean;
  searchError?: string | null;
  searchResults?: AppSearchResultItem[] | null;
  searchQuery?: string;
  onSelectSearchResult?: (item: AppSearchResultItem) => void;
  arch: ArchType;
  setArch: (arch: ArchType) => void;
  androidApi: number;
  setAndroidApi: (api: number) => void;
  format: PackageFormat;
  setFormat: (format: PackageFormat) => void;
  turnstileSiteKey: string;
  onTurnstileToken: (token: string) => void;
  downloadJob: DownloadJobEvent | null;
  isDownloading: boolean;
  onStartDownload: () => void;
  onCancelDownload?: () => void;
  onOpenReport: (packageId: string) => void;
}

export function AppResultCard({
  lang,
  app,
  loading,
  error,
  searchLoading = false,
  searchError = null,
  searchResults = null,
  searchQuery = '',
  onSelectSearchResult,
  arch,
  setArch,
  androidApi,
  setAndroidApi,
  format,
  setFormat,
  turnstileSiteKey,
  onTurnstileToken,
  downloadJob,
  isDownloading,
  onStartDownload,
  onCancelDownload,
  onOpenReport,
}: AppResultCardProps) {
  const t = TRANSLATIONS[lang];
  const [iconBroken, setIconBroken] = useState(false);
  const [copiedSha, setCopiedSha] = useState(false);
  const [copiedCert, setCopiedCert] = useState(false);
  const [zoomedShot, setZoomedShot] = useState<string | null>(null);
  const [searchFilter, setSearchFilter] = useState<'all' | 'app' | 'game'>('all');
  const [visibleSearchCount, setVisibleSearchCount] = useState(10);
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    setSearchFilter('all');
    setVisibleSearchCount(10);
  }, [searchQuery, searchResults]);

  const isJobActive = Boolean(
    isDownloading ||
      (downloadJob && downloadJob.status !== 'completed' && downloadJob.status !== 'failed'),
  );

  useEffect(() => {
    if (!isJobActive) return;
    setNowTick(Date.now());
    const id = window.setInterval(() => {
      setNowTick(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [isJobActive]);

  const formatElapsed = (startedAt?: string): string => {
    if (!startedAt) return '00:00';
    const startMs = Date.parse(startedAt);
    if (!Number.isFinite(startMs)) return '00:00';
    const totalSec = Math.max(0, Math.floor((nowTick - startMs) / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const copyToClipboard = async (value: string, onSuccess: () => void) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        onSuccess();
        return;
      }
    } catch {
      // Fallback below
    }

    try {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (copied) {
        onSuccess();
      }
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleCopySha = (sha: string) => {
    void copyToClipboard(sha, () => {
      setCopiedSha(true);
      setTimeout(() => setCopiedSha(false), 1800);
    });
  };

  const handleCopyCert = (certSha: string) => {
    void copyToClipboard(certSha, () => {
      setCopiedCert(true);
      setTimeout(() => setCopiedCert(false), 1800);
    });
  };

  if (loading) {
    return (
      <div className="apk-surface-card rounded-3xl p-6 sm:p-7">
        <div className="flex items-center gap-4">
          <div className="h-20 w-20 shrink-0 animate-pulse rounded-2xl bg-violet-500/20" />
          <div className="flex-1 space-y-2.5">
            <div className="h-6 w-2/3 animate-pulse rounded-lg bg-violet-400/20" />
            <div className="h-4 w-1/2 animate-pulse rounded-lg bg-indigo-400/15" />
            <div className="h-4 w-1/3 animate-pulse rounded-lg bg-blue-400/15" />
          </div>
        </div>
        <div className="mt-6 space-y-2 rounded-2xl border border-violet-400/15 bg-[#0e0a26]/70 p-4">
          <div className="flex items-center gap-3 text-sm font-semibold text-blue-300">
            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-blue-400 border-t-transparent" />
            <span>{t.loadingTitle}</span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">{t.loadingSubtitle}</p>
        </div>
        <div className="mt-5 grid grid-cols-3 gap-3">
          <div className="h-10 animate-pulse rounded-xl bg-violet-500/15" />
          <div className="h-10 animate-pulse rounded-xl bg-violet-500/15" />
          <div className="h-10 animate-pulse rounded-xl bg-violet-500/15" />
        </div>
      </div>
    );
  }

  if (searchLoading) {
    return (
      <div className="apk-surface-card rounded-3xl p-6 sm:p-7">
        <div className="space-y-2 rounded-2xl border border-violet-400/15 bg-[#0e0a26]/70 p-4">
          <div className="flex items-center gap-3 text-sm font-semibold text-blue-300">
            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-blue-400 border-t-transparent" />
            <span>{t.nameSearchLoadingTitle}</span>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">{t.nameSearchLoadingSubtitle}</p>
        </div>
        <div className="mt-4 space-y-2.5">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="flex items-center gap-3 rounded-2xl border border-violet-400/10 bg-[#120d31]/60 p-3"
            >
              <div className="h-12 w-12 shrink-0 animate-pulse rounded-xl bg-violet-500/20" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-1/2 animate-pulse rounded bg-violet-400/20" />
                <div className="h-3 w-1/3 animate-pulse rounded bg-indigo-400/15" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="apk-surface-card rounded-3xl border-rose-500/35 p-6 sm:p-7">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-300">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-base font-bold text-rose-200">
              {lang === 'ar' ? 'تعذّر متابعة الطلب' : 'Request Blocked or Not Found'}
            </h3>
            <p className="text-sm leading-relaxed text-slate-200">{error}</p>
          </div>
        </div>
      </div>
    );
  }

  if (!app && searchError) {
    return (
      <div className="apk-surface-card rounded-3xl border-rose-500/35 p-6 sm:p-7">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-300">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-base font-bold text-rose-200">
              {t.nameSearchFailed}
            </h3>
            <p className="text-xs leading-relaxed text-slate-300">{searchError}</p>
          </div>
        </div>
      </div>
    );
  }

  if (!app && searchResults !== null) {
    const filteredResults = searchResults.filter((item) => {
      if (searchFilter === 'all') return true;
      return (item.categoryType || 'app') === searchFilter;
    });
    const visibleResults = filteredResults.slice(0, visibleSearchCount);
    const hasMore = filteredResults.length > visibleSearchCount;

    return (
      <div className="apk-surface-card rounded-3xl p-6 sm:p-7">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-violet-400/15 pb-3">
          <h2 className="text-base font-extrabold text-white">
            {t.nameSearchResultsTitle}:{' '}
            <span translate="no" className="notranslate text-violet-300">
              "{searchQuery}"
            </span>
          </h2>
          <span className="font-mono text-xs text-slate-400 tabular-nums">
            {filteredResults.length}
          </span>
        </div>

        {/* Category Filter Tabs */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'all', label: t.filterAll },
              { id: 'app', label: t.filterApps },
              { id: 'game', label: t.filterGames },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setSearchFilter(tab.id);
                setVisibleSearchCount(10);
              }}
              className={`rounded-xl px-3 py-1.5 text-xs font-bold transition-colors ${
                searchFilter === tab.id
                  ? 'bg-violet-600 text-white'
                  : 'border border-violet-400/20 bg-[#120d31]/80 text-slate-300 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {filteredResults.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-300">{t.nameSearchNoResults}</p>
        ) : (
          <div className="space-y-3">
            <div className="max-h-[460px] space-y-2.5 overflow-y-auto pe-1">
              {visibleResults.map((item) => (
                <button
                  key={item.packageId}
                  type="button"
                  disabled={!item.isFree}
                  onClick={() => {
                    if (item.isFree && onSelectSearchResult) {
                      onSelectSearchResult(item);
                    }
                  }}
                  className={`flex w-full items-center gap-3.5 rounded-2xl border p-3 text-start transition-colors ${
                    item.isFree
                      ? 'border-violet-400/20 bg-[#120d31]/80 hover:border-blue-400/60 hover:bg-[#17113d]'
                      : 'cursor-not-allowed border-slate-700/50 bg-[#0d0a24]/60 opacity-65'
                  }`}
                >
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-violet-400/20 bg-[#0d0923]">
                    {item.icon ? (
                      <img
                        src={item.icon}
                        alt={item.title}
                        className="h-full w-full object-cover"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <Package className="h-6 w-6 text-violet-300" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <div
                        translate="no"
                        className="notranslate truncate text-sm font-bold text-white"
                        title={item.title}
                      >
                        {item.title}
                      </div>
                      <span
                        className={`shrink-0 text-[11px] font-bold ${
                          item.isFree ? 'text-emerald-400' : 'text-rose-300'
                        }`}
                      >
                        {item.isFree ? t.freeBadge : t.paidUnavailableBadge}
                      </span>
                    </div>

                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-300">
                      <span translate="no" className="notranslate truncate text-violet-200/90">
                        {item.developer}
                      </span>
                      <span aria-hidden="true" className="text-slate-500">
                        ·
                      </span>
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Star className="h-3 w-3 text-amber-400" />
                        {item.rating}
                      </span>
                    </div>
                  </div>
                </button>
              ))}
            </div>

            {hasMore && (
              <button
                type="button"
                onClick={() => setVisibleSearchCount((prev) => prev + 10)}
                className="w-full rounded-2xl border border-violet-400/30 bg-[#140f36]/80 py-2.5 text-xs font-bold text-violet-100 transition-colors hover:border-blue-400/60 hover:bg-violet-600/25"
              >
                {t.showMoreResults} ({filteredResults.length - visibleSearchCount})
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  if (!app) {
    return (
      <div className="apk-surface-card rounded-3xl p-6 sm:p-7">
        <div className="flex items-center gap-4">
          <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-gradient-to-br from-violet-600/30 to-blue-600/30 p-2">
            <img
              src="/assets/aistudio/apk-hub-icon-rounded_cd33fe83.png"
              alt="APK Hub"
              className="h-full w-full rounded-xl object-cover"
              referrerPolicy="no-referrer"
            />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">{t.emptyCardTitle}</h2>
            <p className="mt-1 text-sm leading-relaxed text-slate-300">{t.emptyCardDesc}</p>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-3 border-t border-violet-400/15 pt-5 text-xs text-slate-300 sm:grid-cols-3">
          <div className="rounded-xl bg-[#110c2e]/70 p-3">
            <div className="font-semibold text-white">APK & Split XAPK</div>
            <div className="mt-0.5 text-slate-400">
              {lang === 'ar' ? 'تجميع تلقائي + OBB' : 'Auto-bundled + OBB'}
            </div>
          </div>
          <div className="rounded-xl bg-[#110c2e]/70 p-3">
            <div className="font-semibold text-white">SHA256 Verified</div>
            <div className="mt-0.5 text-slate-400">
              {lang === 'ar' ? 'بصمة تحقق لكل ملف' : 'Per-file checksum'}
            </div>
          </div>
          <div className="col-span-2 rounded-xl bg-[#110c2e]/70 p-3 sm:col-span-1">
            <div className="font-semibold text-white">24h Smart Cache</div>
            <div className="mt-0.5 text-slate-400">
              {lang === 'ar' ? 'تنظيف تلقائي كل 24س' : 'Auto-purged every 24h'}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const hasNumericVersion = (ver: string | null | undefined): boolean => {
    if (!ver) return false;
    const trimmed = ver.trim();
    if (!trimmed) return false;
    if (/varies|latest|متغير/i.test(trimmed)) return false;
    return /\d/.test(trimmed);
  };

  const normalizeVersionCompare = (ver: string): string =>
    ver.trim().replace(/^v/i, '').toLowerCase();

  // Check if current selection (arch + format) already has a completed job or matching 24h cache
  const jobMatchesSelection = Boolean(
    downloadJob?.status === 'completed' &&
      downloadJob.result &&
      (!downloadJob.result.requestedArch || downloadJob.result.requestedArch === arch) &&
      (!downloadJob.result.preferredFormat || downloadJob.result.preferredFormat === format),
  );

  const cacheMatchesSelection = Boolean(
    app.cachedAvailable &&
      (!app.cachedAvailable.requestedArch || app.cachedAvailable.requestedArch === arch) &&
      (!app.cachedAvailable.preferredFormat || app.cachedAvailable.preferredFormat === format),
  );

  const preparedResult = jobMatchesSelection
    ? {
        cacheKey: downloadJob!.result!.cacheKey,
        downloadUrl: downloadJob!.result!.downloadUrl,
        filename: downloadJob!.result!.filename,
        sizeBytes: downloadJob!.result!.sizeBytes,
        sha256: downloadJob!.result!.sha256,
        certSha256: downloadJob!.result!.certSha256 ?? null,
        format: downloadJob!.result!.format,
        providerUsed: downloadJob!.result!.providerUsed,
        sourceUsed: downloadJob!.result!.sourceUsed || downloadJob!.result!.providerUsed,
        versionName: downloadJob!.result!.versionName ?? null,
        requestedArch: downloadJob!.result!.requestedArch || arch,
        actualArch: downloadJob!.result!.actualArch || arch,
        isSplitArchive: Boolean(downloadJob!.result!.isSplitArchive),
        fallbackToArmv7: Boolean(downloadJob!.result!.fallbackToArmv7),
        archWarningAr: downloadJob!.result!.archWarningAr ?? null,
        archWarningEn: downloadJob!.result!.archWarningEn ?? null,
        fileInfo: downloadJob!.result!.fileInfo,
        fromCache: downloadJob!.result!.fromCache,
      }
    : cacheMatchesSelection && app.cachedAvailable
      ? {
          cacheKey: app.cachedAvailable.cacheKey,
          downloadUrl: `/api/download/file/${app.cachedAvailable.cacheKey}`,
          filename: app.cachedAvailable.filename,
          sizeBytes: app.cachedAvailable.sizeBytes,
          sha256: app.cachedAvailable.sha256,
          certSha256: app.cachedAvailable.certSha256 ?? null,
          format: app.cachedAvailable.format,
          providerUsed: app.cachedAvailable.providerUsed,
          sourceUsed: app.cachedAvailable.sourceUsed || app.cachedAvailable.providerUsed,
          versionName: app.cachedAvailable.versionName ?? null,
          requestedArch: app.cachedAvailable.requestedArch || arch,
          actualArch: app.cachedAvailable.actualArch || arch,
          isSplitArchive: Boolean(app.cachedAvailable.isSplitArchive),
          fallbackToArmv7: Boolean(app.cachedAvailable.fallbackToArmv7),
          archWarningAr: app.cachedAvailable.archWarningAr ?? null,
          archWarningEn: app.cachedAvailable.archWarningEn ?? null,
          fileInfo: app.cachedAvailable.fileInfo,
          fromCache: true,
        }
      : null;

  const isPrepared = Boolean(preparedResult);
  const expectedFileFormat = format === 'xapk' ? 'XAPK' : 'APK';
  const activeFileFormat = preparedResult ? preparedResult.format : expectedFileFormat;
  const activeSha = preparedResult?.sha256 || '';
  const activeCertSha = preparedResult?.certSha256 ?? null;
  const activeSource = preparedResult?.sourceUsed || preparedResult?.providerUsed || '';
  const activeProvider = preparedResult?.providerUsed || '';
  const displaySourceLabel =
    activeSource && activeProvider && activeSource !== activeProvider
      ? `${activeProvider} (${activeSource})`
      : activeSource;
  const isApkPure = activeSource.toLowerCase().includes('apk-pure');
  const activeDownloadUrl = preparedResult?.downloadUrl || '';
  const activeFilename = preparedResult?.filename || '';
  const previewFilename =
    activeFilename ||
    buildDownloadFilename({
      appTitle: app.title,
      packageId: app.packageId,
      versionName: app.version,
      extension: format,
    });
  const isXapkResult = Boolean(
    preparedResult &&
      (preparedResult.isSplitArchive ||
        preparedResult.format.toUpperCase().includes('XAPK') ||
        preparedResult.filename.toLowerCase().endsWith('.xapk')),
  );
  const isArmv7Fallback = Boolean(preparedResult?.fallbackToArmv7);

  const fileInfo = preparedResult?.fileInfo;
  const extractedVersion = fileInfo?.versionName || preparedResult?.versionName || null;
  const versionDiffersFromStore = Boolean(
    isPrepared &&
      hasNumericVersion(extractedVersion) &&
      hasNumericVersion(app.version) &&
      normalizeVersionCompare(extractedVersion!) !== normalizeVersionCompare(app.version),
  );
  const realSizeMb = preparedResult
    ? `${(preparedResult.sizeBytes / (1024 * 1024)).toFixed(2)} MB`
    : '';
  const isFileVerified = Boolean(
    fileInfo ? fileInfo.packageMatched : isPrepared,
  );

  return (
    <div className="space-y-4">
      {/* Store Info Card (from Google Play) */}
      <div className="apk-surface-card rounded-3xl p-6 sm:p-7">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-violet-300">
          <span>{t.storeInfoTitle}</span>
          {app.metadataSource === 'f-droid' && (
            <span translate="no" className="notranslate font-mono text-slate-400" dir="ltr">
              F-Droid
            </span>
          )}
        </div>

        {/* Header Row: Icon + App Name + Clean Unboxed Metadata (NO Google Play Size) */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-violet-400/20 bg-[#120d31]">
            {app.icon && !iconBroken ? (
              <img
                src={app.icon}
                alt={app.title}
                className="h-full w-full object-cover"
                referrerPolicy="no-referrer"
                onError={() => setIconBroken(true)}
              />
            ) : (
              <Package className="h-9 w-9 text-violet-300" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-3">
              <h2
                translate="no"
                className="notranslate truncate text-xl font-extrabold text-white"
                title={app.title}
              >
                {app.title}
              </h2>
              <button
                type="button"
                onClick={() => onOpenReport(app.packageId)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-violet-400/20 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-rose-400/40 hover:text-rose-200 whitespace-nowrap"
              >
                <Flag className="h-3.5 w-3.5" />
                <span>{t.reportBtn}</span>
              </button>
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-300">
              <span translate="no" className="notranslate font-medium text-violet-200">
                {app.developer}
              </span>
              <span aria-hidden="true">·</span>
              <span translate="no" className="notranslate font-mono text-slate-300" dir="ltr">
                {app.packageId}
              </span>
            </div>

            {/* Store typographic metadata strip — strictly NO Google Play size */}
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-slate-200 tabular-nums">
              <span className="font-bold text-emerald-400">{t.freeBadge}</span>
              <span aria-hidden="true" className="text-slate-500">
                ·
              </span>
              <span translate="no" className="notranslate">
                v{app.version}
              </span>
              <span aria-hidden="true" className="text-slate-500">
                ·
              </span>
              <span translate="no" className="notranslate">
                {app.androidRequired}
              </span>
              <span aria-hidden="true" className="text-slate-500">
                ·
              </span>
              <span className="inline-flex items-center gap-1">
                <Star className="h-3.5 w-3.5 text-amber-400" />
                {app.rating}
              </span>
            </div>
          </div>
        </div>

        {/* Controls: Architecture, Android API & Format */}
        <div className="mt-5 grid grid-cols-1 gap-3 border-t border-violet-400/15 pt-5 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-300">{t.archLabel}</label>
            <div className="grid grid-cols-2 gap-2">
              {(['arm64-v8a', 'armeabi-v7a'] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  translate="no"
                  onClick={() => setArch(item)}
                  className={`notranslate rounded-xl border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                    arch === item
                      ? 'border-blue-400 bg-blue-600/25 text-white'
                      : 'border-violet-400/20 bg-[#120d30]/70 text-slate-300 hover:border-violet-300/40'
                  }`}
                >
                  {item}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="android-api-select" className="mb-1.5 block text-xs font-semibold text-slate-300">
              {t.androidVerLabel}
            </label>
            <select
              id="android-api-select"
              value={androidApi}
              onChange={(e) => setAndroidApi(Number(e.target.value))}
              className="w-full rounded-xl border border-violet-400/20 bg-[#120d30] px-3 py-2 text-xs font-medium text-white outline-none focus:border-blue-400"
            >
              {ANDROID_VERSIONS.map((v) => (
                <option key={v.api} value={v.api}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1.5 block text-xs font-semibold text-slate-300">{t.formatLabel}</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setFormat('apk')}
                className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                  format === 'apk'
                    ? 'border-violet-400 bg-violet-600/30 text-white'
                    : 'border-violet-400/20 bg-[#120d30]/70 text-slate-300 hover:border-violet-300/40'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                <span>{t.formatApk}</span>
              </button>
              <button
                type="button"
                onClick={() => setFormat('xapk')}
                className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                  format === 'xapk'
                    ? 'border-violet-400 bg-violet-600/30 text-white'
                    : 'border-violet-400/20 bg-[#120d30]/70 text-slate-300 hover:border-violet-300/40'
                }`}
              >
                <HardDrive className="h-3.5 w-3.5" />
                <span>{t.formatXapk}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Pre-Prepare File Expectation Strip (No Play Size) */}
        <div className="mt-4 rounded-xl border border-violet-400/15 bg-[#0e0a25]/70 px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-300 tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <span className="text-slate-400">{t.fileTypeLabel}: </span>
                <span translate="no" className="notranslate font-mono font-bold text-emerald-300">
                  {activeFileFormat}
                </span>
                {!isPrepared && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                    ~ {t.expectedBadge}
                  </span>
                )}
              </span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span>
                <span className="text-slate-400">{t.fileSizeLabel}: </span>
                <span className="font-semibold text-slate-200">
                  {isPrepared ? realSizeMb : t.sizeDeterminedAfterPrepare}
                </span>
              </span>
            </div>
            <span translate="no" className="notranslate font-mono text-[11px] text-slate-400" dir="ltr">
              {preparedResult?.actualArch || arch}
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-semibold text-slate-400">{t.finalFilenameLabel}:</span>
            <span
              translate="no"
              className="notranslate truncate font-mono font-semibold text-violet-200 select-text"
              dir="ltr"
            >
              {previewFilename}
            </span>
          </div>
        </div>

        {/* Turnstile Captcha if configured */}
        {turnstileSiteKey && (
          <div className="mt-4">
            <TurnstileWidget siteKey={turnstileSiteKey} onToken={onTurnstileToken} />
          </div>
        )}

        {/* Primary Action Row: Prepare / Direct Cached Download + Aurora Store */}
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {isPrepared && activeDownloadUrl ? (
            <a
              href={activeDownloadUrl}
              download={activeFilename}
              className="apk-download-btn flex min-h-[44px] items-center justify-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold text-white shadow-lg shadow-emerald-950/40 whitespace-nowrap"
            >
              <Download className="h-4 w-4 shrink-0" />
              <span>{t.saveFileBtn}</span>
            </a>
          ) : (
            <button
              type="button"
              onClick={onStartDownload}
              disabled={isDownloading}
              className="apk-download-btn flex min-h-[44px] items-center justify-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold text-white shadow-lg shadow-emerald-950/40 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
            >
              <Download className="h-4 w-4 shrink-0" />
              <span>{isDownloading ? t.downloadingBtn : t.downloadBtn}</span>
            </button>
          )}

          <a
            href={buildAuroraMarketUrl(app.packageId)}
            className="flex min-h-[44px] items-center justify-center gap-2 rounded-2xl border border-violet-400/45 bg-[#16103a]/80 px-5 py-3 text-sm font-bold text-violet-100 transition-colors hover:border-violet-300 hover:bg-violet-600/20 whitespace-nowrap"
          >
            <ExternalLink className="h-4 w-4 shrink-0" />
            <span>{t.auroraOpenBtn}</span>
          </a>
        </div>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <a
            href={buildAuroraAndroidIntentUrl(app.packageId)}
            className="underline decoration-violet-400/40 underline-offset-4 hover:text-violet-200"
          >
            {t.auroraIntentBtn}
          </a>
          {preparedResult && (
            <div className="flex items-center gap-3">
              {preparedResult.fromCache && (
                <span className="text-emerald-300 tabular-nums">
                  {t.cached24h} · {realSizeMb}
                </span>
              )}
              <button
                type="button"
                onClick={onStartDownload}
                disabled={isDownloading}
                className="underline decoration-violet-400/40 underline-offset-4 hover:text-violet-200 disabled:opacity-50"
              >
                {t.reprepareBtn}
              </button>
            </div>
          )}
        </div>

        {/* Background Job Preparation Progress (2s polling) OR Clean Fallback Card */}
        {downloadJob && (!isPrepared || downloadJob.status === 'failed' || isDownloading) && (
          downloadJob.status === 'failed' ? (
            <div className="mt-5 rounded-2xl border border-amber-400/30 bg-[#0d0923]/90 p-4">
              <div className="flex items-center gap-2.5 text-sm font-bold text-amber-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
                <span>
                  {downloadJob.errorCode === 'FILE_TOO_LARGE' ||
                  downloadJob.errorCode === 'INSUFFICIENT_DISK_SPACE' ||
                  downloadJob.errorCode === 'CANCELLED' ||
                  downloadJob.errorCode === 'ARCH_UNAVAILABLE_ON_SOURCE'
                    ? lang === 'ar'
                      ? downloadJob.messageAr
                      : downloadJob.messageEn
                    : t.directFailedTitle}
                </span>
              </div>
              {(downloadJob.stalledProviderNoticeAr || downloadJob.stalledProviderNoticeEn) && (
                <p className="mt-2 text-xs text-amber-300/90">
                  {lang === 'ar'
                    ? downloadJob.stalledProviderNoticeAr
                    : downloadJob.stalledProviderNoticeEn}
                </p>
              )}
              <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {TOP_FALLBACK_SOURCE_IDS.map((id) => {
                  const src = ALTERNATIVE_SOURCES.find((s) => s.id === id);
                  if (!src) return null;
                  if (src.disabled) {
                    return (
                      <div
                        key={src.id}
                        aria-disabled="true"
                        className="flex cursor-not-allowed items-center justify-center gap-1.5 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-semibold text-slate-400 opacity-75"
                      >
                        <span translate="no" className="notranslate">
                          {src.name}
                        </span>
                        <span className="text-[10px]">
                          ({lang === 'ar' ? 'معطّل' : 'Disabled'})
                        </span>
                      </div>
                    );
                  }
                  const href = buildAlternativeSourceUrl(
                    src,
                    app.packageId,
                    app.title,
                    app.titleEn,
                  );
                  return (
                    <a
                      key={src.id}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      translate="no"
                      className="notranslate flex items-center justify-center gap-1.5 rounded-xl border border-violet-400/30 bg-[#151038]/90 px-3 py-2 text-xs font-bold text-white transition-colors hover:border-blue-400/70 hover:bg-violet-600/25"
                    >
                      <span>{src.name}</span>
                      <ExternalLink className="h-3 w-3 shrink-0 text-blue-300" />
                    </a>
                  );
                })}
              </div>
            </div>
          ) : (() => {
            const hasKnownTotal = Boolean(downloadJob.totalBytes && downloadJob.totalBytes > 0);
            const isIndeterminate = !hasKnownTotal && downloadJob.status !== 'completed';
            const downloadedMb = ((downloadJob.downloadedBytes ?? 0) / (1024 * 1024)).toFixed(2);
            const totalMb = hasKnownTotal
              ? (downloadJob.totalBytes! / (1024 * 1024)).toFixed(2)
              : null;
            const speedMb =
              typeof downloadJob.speedBytesPerSec === 'number' && downloadJob.speedBytesPerSec > 0
                ? (downloadJob.speedBytesPerSec / (1024 * 1024)).toFixed(2)
                : '0.00';
            const elapsedStr = formatElapsed(downloadJob.startedAt);

            return (
              <div className="mt-5 space-y-3">
                <div className="rounded-2xl border border-violet-400/20 bg-[#0d0923]/85 p-4">
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold">
                    <span className="text-violet-300">
                      {lang === 'ar' ? 'المرحلة: ' : 'Stage: '}
                      {lang === 'ar'
                        ? downloadJob.stageLabelAr ||
                          (downloadJob.status === 'queued'
                            ? 'في الانتظار'
                            : downloadJob.status === 'checking-cache'
                              ? 'التحقق من الكاش'
                              : downloadJob.status === 'fetching'
                                ? 'جلب'
                                : downloadJob.status === 'hashing' || downloadJob.status === 'bundling'
                                  ? 'تحليل'
                                  : 'جاهز')
                        : downloadJob.stageLabelEn || downloadJob.status}
                    </span>

                    <div className="flex items-center gap-2">
                      {onCancelDownload && downloadJob.status !== 'completed' && (
                        <button
                          type="button"
                          onClick={onCancelDownload}
                          className="rounded-lg border border-rose-400/35 bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-bold text-rose-200 transition-colors hover:bg-rose-500/25"
                        >
                          {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                    <span className="text-slate-200">
                      {lang === 'ar' ? downloadJob.messageAr : downloadJob.messageEn}
                    </span>
                    <span className="shrink-0 font-mono text-blue-300 tabular-nums">
                      {hasKnownTotal || downloadJob.status === 'completed'
                        ? `${downloadJob.isEstimatedTotal ? '~' : ''}${downloadJob.percent}%`
                        : '—'}
                    </span>
                  </div>

                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                    {isIndeterminate ? (
                      <div className="apk-progress-indeterminate h-full rounded-full bg-gradient-to-r from-violet-500 via-blue-400 to-violet-500" />
                    ) : (
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          downloadJob.status === 'completed'
                            ? 'bg-emerald-500'
                            : 'bg-gradient-to-r from-violet-500 to-blue-500'
                        }`}
                        style={{ width: `${downloadJob.percent}%` }}
                      />
                    )}
                  </div>

                  {/* Live Metrics: Downloaded MB, Speed MB/s, Elapsed Time */}
                  <div
                    translate="no"
                    dir="ltr"
                    className="notranslate mt-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-300 tabular-nums"
                  >
                    <span>
                      <span>{downloadedMb} MB</span>
                      {totalMb ? (
                        <span>{` / ${downloadJob.isEstimatedTotal ? '~' : ''}${totalMb} MB`}</span>
                      ) : (
                        <>
                          {' · '}
                          <span dir={lang === 'ar' ? 'rtl' : 'ltr'} className="font-sans text-slate-400">
                            {lang === 'ar' ? 'الحجم المتوقع: غير معروف' : 'Expected size: Unknown'}
                          </span>
                        </>
                      )}
                    </span>
                    <div className="flex items-center gap-3 text-slate-400">
                      <span className="text-blue-300">{speedMb} MB/s</span>
                      <span>⏱ {elapsedStr}</span>
                    </div>
                  </div>

                  {(downloadJob.stalledProviderNoticeAr || downloadJob.stalledProviderNoticeEn) && (
                    <div className="mt-2 flex items-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                      <span>
                        {lang === 'ar'
                          ? downloadJob.stalledProviderNoticeAr
                          : downloadJob.stalledProviderNoticeEn}
                      </span>
                    </div>
                  )}

                  {downloadJob.triedProviders.length > 0 && (
                    <div className="mt-2 text-[11px] text-slate-400">
                      {lang === 'ar' ? 'المصادر المجربة: ' : 'Tried providers: '}
                      <span translate="no" className="notranslate font-mono text-slate-300">
                        {downloadJob.triedProviders.join(' → ')}
                      </span>
                    </div>
                  )}
                </div>

                {/* Slow Download / >150MB Fallback Card (keeps active download running) */}
                {downloadJob.slowDownloadWarning && (
                  <div className="rounded-2xl border border-amber-400/30 bg-[#0d0923]/90 p-4">
                    <div className="flex items-center gap-2 text-xs font-bold text-amber-200">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
                      <span>
                        {lang === 'ar'
                          ? 'التحميل بطيء، حمّل مباشرة من أحد المصادر'
                          : 'Download is slow — download directly from a source'}
                      </span>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      {TOP_FALLBACK_SOURCE_IDS.map((id) => {
                        const src = ALTERNATIVE_SOURCES.find((s) => s.id === id);
                        if (!src) return null;
                        if (src.disabled) {
                          return (
                            <div
                              key={src.id}
                              aria-disabled="true"
                              className="flex cursor-not-allowed items-center justify-center gap-1.5 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-semibold text-slate-400 opacity-75"
                            >
                              <span translate="no" className="notranslate">
                                {src.name}
                              </span>
                              <span className="text-[10px]">
                                ({lang === 'ar' ? 'معطّل' : 'Disabled'})
                              </span>
                            </div>
                          );
                        }
                        const href = buildAlternativeSourceUrl(
                          src,
                          app.packageId,
                          app.title,
                          app.titleEn,
                        );
                        return (
                          <a
                            key={src.id}
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            translate="no"
                            className="notranslate flex items-center justify-center gap-1.5 rounded-xl border border-violet-400/30 bg-[#151038]/90 px-3 py-2 text-xs font-bold text-white transition-colors hover:border-blue-400/70 hover:bg-violet-600/25"
                          >
                            <span>{src.name}</span>
                            <ExternalLink className="h-3 w-3 shrink-0 text-blue-300" />
                          </a>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })()
        )}

        {/* Store Screenshots Strip */}
        {app.screenshots.length > 0 && (
          <div className="mt-5 border-t border-violet-400/15 pt-4">
            <h3 className="mb-2.5 text-xs font-bold text-slate-300">{t.screenshotsTitle}</h3>
            <div className="flex gap-3 overflow-x-auto pb-2">
              {app.screenshots.map((shot, idx) => (
                <button
                  key={`${shot}-${idx}`}
                  type="button"
                  onClick={() => setZoomedShot(shot)}
                  className="h-36 shrink-0 overflow-hidden rounded-xl border border-violet-400/20 bg-[#120d31] transition-transform hover:scale-[1.02]"
                >
                  <img
                    src={shot}
                    alt={`${app.title} screenshot ${idx + 1}`}
                    className="h-full w-auto object-cover"
                    referrerPolicy="no-referrer"
                  />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Store Description */}
        {app.description && (
          <div className="mt-4 border-t border-violet-400/15 pt-4">
            <h3 className="mb-1.5 text-xs font-bold text-slate-300">{t.descriptionTitle}</h3>
            <p className="line-clamp-3 text-xs leading-relaxed text-slate-300">{app.description}</p>
          </div>
        )}
      </div>

      {/* Clearly Separated Card: File Info (from the file itself) — shown after preparation */}
      {isPrepared && preparedResult && (
        <div className="apk-surface-card rounded-3xl border-emerald-400/30 p-6 sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-violet-400/15 pb-3">
            <h3 className="text-sm font-extrabold text-white">{t.fileInfoTitle}</h3>
            {isFileVerified && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-1 text-xs font-bold text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>{t.verifiedBadge}</span>
              </span>
            )}
          </div>

          {versionDiffersFromStore && (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
              <span>{t.versionMismatchNote}</span>
            </div>
          )}

          {(preparedResult.archWarningAr ||
            preparedResult.archWarningEn ||
            (fileInfo && !fileInfo.archMatched && fileInfo.libArchs.length > 0)) && (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
              <span>
                {lang === 'ar'
                  ? preparedResult.archWarningAr ||
                    `المعمارية في الملف: ${fileInfo?.libArchs.join(', ')}`
                  : preparedResult.archWarningEn ||
                    `File architecture: ${fileInfo?.libArchs.join(', ')}`}
              </span>
            </div>
          )}

          {/* Extracted APK/XAPK Metadata Grid */}
          <div className="mt-4 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
            <div className="rounded-xl border border-violet-400/15 bg-[#0e0a25]/70 px-3.5 py-2.5">
              <div className="text-[11px] font-semibold text-slate-400">{t.filePkgNameLabel}</div>
              <div
                translate="no"
                className="notranslate mt-0.5 truncate font-mono font-bold text-white select-text"
                dir="ltr"
              >
                {fileInfo?.filePackageName || app.packageId}
              </div>
            </div>

            <div className="rounded-xl border border-violet-400/15 bg-[#0e0a25]/70 px-3.5 py-2.5 tabular-nums">
              <div className="text-[11px] font-semibold text-slate-400">{t.fileVersionLabel}</div>
              <div
                translate="no"
                className="notranslate mt-0.5 font-mono font-bold text-white select-text"
                dir="ltr"
              >
                {extractedVersion ? `v${extractedVersion}` : '—'}
                {fileInfo?.versionCode ? (
                  <span className="ms-2 text-[11px] font-normal text-slate-300">
                    ({t.fileVersionCodeLabel}: {fileInfo.versionCode})
                  </span>
                ) : null}
              </div>
            </div>

            <div className="rounded-xl border border-violet-400/15 bg-[#0e0a25]/70 px-3.5 py-2.5 tabular-nums">
              <div className="text-[11px] font-semibold text-slate-400">{t.fileSdkLabel}</div>
              <div
                translate="no"
                className="notranslate mt-0.5 font-mono font-semibold text-violet-200"
                dir="ltr"
              >
                minSdk {fileInfo?.minSdk ?? '—'} · targetSdk {fileInfo?.targetSdk ?? '—'}
              </div>
            </div>

            <div className="rounded-xl border border-violet-400/15 bg-[#0e0a25]/70 px-3.5 py-2.5">
              <div className="text-[11px] font-semibold text-slate-400">{t.fileLibArchsLabel}</div>
              <div
                translate="no"
                className={`mt-0.5 font-mono font-semibold text-blue-200 ${
                  fileInfo?.libArchs && fileInfo.libArchs.length > 0 ? 'notranslate' : ''
                }`}
                dir={fileInfo?.libArchs && fileInfo.libArchs.length > 0 ? 'ltr' : undefined}
              >
                {fileInfo?.libArchs && fileInfo.libArchs.length > 0
                  ? fileInfo.libArchs.join(', ')
                  : t.fileNoNativeLibs}
              </div>
            </div>

            <div className="rounded-xl border border-violet-400/15 bg-[#0e0a25]/70 px-3.5 py-2.5 tabular-nums">
              <div className="text-[11px] font-semibold text-slate-400">{t.fileTypeLabel}</div>
              <div
                translate="no"
                className="notranslate mt-0.5 font-mono font-bold text-emerald-300"
                dir="ltr"
              >
                {preparedResult.format}
              </div>
            </div>

            <div className="rounded-xl border border-violet-400/15 bg-[#0e0a25]/70 px-3.5 py-2.5 tabular-nums">
              <div className="text-[11px] font-semibold text-slate-400">{t.fileSizeLabel}</div>
              <div translate="no" className="notranslate mt-0.5 font-mono font-bold text-white" dir="ltr">
                {realSizeMb}{' '}
                <span className="text-[11px] font-normal text-slate-400">
                  ({formatBytes(preparedResult.sizeBytes)})
                </span>
              </div>
            </div>
          </div>

          {/* Direct Download Bar from Cached Prepared File */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-400/15 bg-[#0e0a25]/70 px-3.5 py-2.5 text-xs">
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-semibold text-slate-400">{t.finalFilenameLabel}</div>
              <div
                translate="no"
                className="notranslate truncate font-mono font-semibold text-violet-200 select-text"
                dir="ltr"
              >
                {activeFilename}
              </div>
            </div>
            <a
              href={activeDownloadUrl}
              download={activeFilename}
              className="apk-primary-btn inline-flex shrink-0 items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t.saveFileBtn}</span>
            </a>
          </div>

          {isArmv7Fallback && (
            <p className="mt-2.5 text-[11px] text-blue-200/90">{t.armv7FallbackNotice}</p>
          )}

          {isXapkResult && (
            <div className="mt-3 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                <div className="space-y-1.5">
                  <p className="font-semibold leading-relaxed">{t.xapkSplitNotice}</p>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold">
                    <a
                      href="https://github.com/Aefyr/SAI/releases"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-amber-200 underline decoration-amber-300/60 underline-offset-4 hover:text-white"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>{t.installSaiLabel}</span>
                    </a>
                    <a
                      href="https://f-droid.org/packages/com.aefyr.sai.fdroid/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-amber-200 underline decoration-amber-300/60 underline-offset-4 hover:text-white"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>{t.installSaiFdroidLabel}</span>
                    </a>
                    <a
                      href="https://auroraoss.com/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-violet-200 underline decoration-violet-300/60 underline-offset-4 hover:text-white"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>{t.installAuroraLabel}</span>
                    </a>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Source Used, APKPure Warning, File SHA256 & Signing Certificate SHA-256 */}
          <div className="mt-3 space-y-2.5">
            {displaySourceLabel && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-400/15 bg-[#0e0a25]/70 px-3.5 py-2 text-xs">
                <span className="font-semibold text-slate-400">{t.sourceUsedLabel}:</span>
                <span translate="no" className="notranslate font-mono font-semibold text-blue-300" dir="ltr">
                  {displaySourceLabel}
                </span>
              </div>
            )}

            {isApkPure && (
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                <span className="leading-relaxed font-medium">{t.apkPureWarning}</span>
              </div>
            )}

            {activeSha && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-violet-400/15 bg-[#0e0a25]/70 px-3.5 py-2.5 text-xs">
                <div className="min-w-0">
                  <span className="font-semibold text-slate-400">{t.sha256Label}: </span>
                  <span
                    translate="no"
                    className="notranslate block truncate font-mono text-emerald-300 tabular-nums select-text"
                    dir="ltr"
                  >
                    {activeSha}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopySha(activeSha)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-violet-400/20 px-2.5 py-1 text-xs text-slate-200 hover:bg-violet-500/20"
                >
                  {copiedSha ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedSha ? t.copied : t.copy}</span>
                </button>
              </div>
            )}

            {activeSha && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-violet-400/15 bg-[#0e0a25]/70 px-3.5 py-2.5 text-xs">
                <div className="min-w-0">
                  <span className="font-semibold text-slate-400">{t.certSha256Label}: </span>
                  {activeCertSha ? (
                    <span
                      translate="no"
                      className="notranslate block truncate font-mono text-violet-200 tabular-nums select-text"
                      dir="ltr"
                    >
                      {activeCertSha}
                    </span>
                  ) : (
                    <span className="block text-slate-400">{t.certSha256Unavailable}</span>
                  )}
                </div>
                {activeCertSha && (
                  <button
                    type="button"
                    onClick={() => handleCopyCert(activeCertSha)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-violet-400/20 px-2.5 py-1 text-xs text-slate-200 hover:bg-violet-500/20"
                  >
                    {copiedCert ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedCert ? t.copied : t.copy}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Screenshot Lightbox */}
      {zoomedShot && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={() => setZoomedShot(null)}
        >
          <div className="relative max-h-[90vh] max-w-4xl" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setZoomedShot(null)}
              className="absolute -top-3 -right-3 flex h-9 w-9 items-center justify-center rounded-full bg-slate-900 text-white shadow-lg hover:bg-slate-800"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
            <img
              src={zoomedShot}
              alt="Screenshot preview"
              className="max-h-[85vh] rounded-2xl border border-violet-400/30 object-contain"
              referrerPolicy="no-referrer"
            />
          </div>
        </div>
      )}
    </div>
  );
}
