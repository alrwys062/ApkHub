import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  FileText,
  Globe,
  HelpCircle,
  Home,
  Layers,
  Search,
  Shield,
  Smartphone,
} from 'lucide-react';
import type {
  AppMetadata,
  AppSearchResultItem,
  ArchType,
  DownloadJobEvent,
  PackageFormat,
} from '../shared/types';
import { DEVICE_PROFILES, SUPPORTED_COUNTRIES } from '../shared/deviceProfiles';
import type { Lang } from './i18n/translations';
import { TRANSLATIONS } from './i18n/translations';
import { classifySearchInput } from './utils/packageParser';
import { AppResultCard } from './components/AppResultCard';
import { AlternativeSourcesGrid } from './components/AlternativeSourcesGrid';
import { HelpAndAuroraView } from './components/HelpAndAuroraView';
import { LegalAndDmcaView } from './components/LegalAndDmcaView';
import { AdminDashboardView } from './components/AdminDashboardView';
import { ReportModal } from './components/ReportModal';

type ActiveView = 'home' | 'help' | 'legal' | 'admin';

const SESSION_JOB_KEY = 'apkhub_active_job';

interface PersistedJobSession {
  jobId: string;
  packageId: string;
  arch: ArchType;
  androidApi: number;
  format: PackageFormat;
  appMeta: AppMetadata;
}

const QUICK_EXAMPLES = [
  { label: 'Firefox', pkg: 'org.mozilla.firefox' },
  { label: 'VLC', pkg: 'org.videolan.vlc' },
  { label: 'Termux', pkg: 'com.termux' },
  { label: 'Telegram', pkg: 'org.telegram.messenger' },
];

export default function App() {
  const [lang, setLang] = useState<Lang>('ar');
  const [view, setView] = useState<ActiveView>('home');

  const [rawInput, setRawInput] = useState('');
  const [country, setCountry] = useState('US');
  const [deviceProfileId, setDeviceProfileId] = useState('pixel_8_pro');
  const [arch, setArch] = useState<ArchType>('arm64-v8a');
  const [androidApi, setAndroidApi] = useState<number>(34);
  const [format, setFormat] = useState<PackageFormat>('apk');

  const [turnstileSiteKey, setTurnstileSiteKey] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [providersOrder, setProvidersOrder] = useState<
    Array<{ id: string; name: string; enabled: boolean; priority: number }>
  >([
    { id: 'apkeep', name: 'apkeep', enabled: true, priority: 1 },
    { id: 'gplayapi', name: 'gplayapi', enabled: true, priority: 2 },
    { id: 'google-play', name: 'google-play', enabled: false, priority: 3 },
    { id: 'aurora-dispenser', name: 'Aurora', enabled: true, priority: 4 },
  ]);

  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [appMeta, setAppMeta] = useState<AppMetadata | null>(null);

  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<AppSearchResultItem[] | null>(null);
  const [activeSearchQuery, setActiveSearchQuery] = useState('');
  const searchAbortRef = useRef<AbortController | null>(null);

  const [downloadJob, setDownloadJob] = useState<DownloadJobEvent | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const pollTimerRef = useRef<number | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);

  const [reportTargetPkg, setReportTargetPkg] = useState<string | null>(null);
  const [adminToken, setAdminToken] = useState<string | null>(null);

  const t = TRANSLATIONS[lang];

  const stopDownloadPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (pollAbortRef.current) {
      pollAbortRef.current.abort();
      pollAbortRef.current = null;
    }
  };

  const saveActiveJobSession = (session: PersistedJobSession) => {
    try {
      window.sessionStorage.setItem(SESSION_JOB_KEY, JSON.stringify(session));
    } catch {
      // ignore storage quota / privacy mode restrictions
    }
  };

  const clearActiveJobSession = () => {
    try {
      window.sessionStorage.removeItem(SESSION_JOB_KEY);
    } catch {
      // ignore
    }
  };

  const startPollingForJob = (activeJobId: string) => {
    stopDownloadPolling();
    let consecutiveFailures = 0;

    const pollOnce = async () => {
      if (pollAbortRef.current) {
        pollAbortRef.current.abort();
      }
      const controller = new AbortController();
      pollAbortRef.current = controller;

      try {
        const statusRes = await fetch(
          `/api/download/status/${encodeURIComponent(activeJobId)}`,
          { signal: controller.signal, cache: 'no-store' },
        );
        if (!statusRes.ok) {
          consecutiveFailures += 1;
          if (statusRes.status === 404 || consecutiveFailures >= 5) {
            stopDownloadPolling();
            clearActiveJobSession();
            setIsDownloading(false);
            setDownloadJob((prev) =>
              prev
                ? {
                    ...prev,
                    status: 'failed',
                    stageLabelAr: 'فشل',
                    stageLabelEn: 'Failed',
                    messageAr: 'انتهت صلاحية مهمة التحميل أو تعذّر متابعة الحالة.',
                    messageEn: 'Download job expired or status polling failed.',
                  }
                : null,
            );
          }
          return;
        }

        consecutiveFailures = 0;
        const payload = (await statusRes.json()) as { job?: DownloadJobEvent };
        if (payload.job) {
          setDownloadJob(payload.job);
          if (payload.job.status === 'completed' || payload.job.status === 'failed') {
            stopDownloadPolling();
            clearActiveJobSession();
            setIsDownloading(false);
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        consecutiveFailures += 1;
        if (consecutiveFailures >= 5) {
          stopDownloadPolling();
          setIsDownloading(false);
        }
      }
    };

    pollTimerRef.current = window.setInterval(() => {
      void pollOnce();
    }, 2000);
  };

  // Sync HTML dir & lang attributes for RTL Arabic / LTR English
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  // Fetch initial public configuration
  useEffect(() => {
    fetch('/api/config')
      .then((res) => res.json())
      .then(
        (data: {
          turnstileSiteKey?: string;
          providers?: Array<{ id: string; name: string; enabled: boolean; priority: number }>;
        }) => {
          if (data.turnstileSiteKey) {
            setTurnstileSiteKey(data.turnstileSiteKey);
          }
          if (Array.isArray(data.providers) && data.providers.length > 0) {
            setProvidersOrder(data.providers.filter((p) => p.id !== 'gplaycli'));
          }
        },
      )
      .catch(() => {
        // ignore initial config network error
      });
  }, []);

  // Recover active download job across page reloads via sessionStorage
  useEffect(() => {
    let parsed: PersistedJobSession | null = null;
    try {
      const raw = window.sessionStorage.getItem(SESSION_JOB_KEY);
      if (raw) {
        const obj = JSON.parse(raw) as Partial<PersistedJobSession>;
        if (obj && typeof obj.jobId === 'string' && obj.appMeta?.packageId) {
          parsed = obj as PersistedJobSession;
        }
      }
    } catch {
      parsed = null;
    }

    if (!parsed) return;

    const restored = parsed;
    setRawInput(restored.packageId);
    if (restored.arch === 'arm64-v8a' || restored.arch === 'armeabi-v7a') {
      setArch(restored.arch);
    }
    if (typeof restored.androidApi === 'number') {
      setAndroidApi(restored.androidApi);
    }
    if (restored.format === 'apk' || restored.format === 'xapk') {
      setFormat(restored.format);
    }
    setAppMeta(restored.appMeta);

    fetch(`/api/download/status/${encodeURIComponent(restored.jobId)}`, { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) {
          clearActiveJobSession();
          return;
        }
        const data = (await res.json()) as { job?: DownloadJobEvent };
        if (!data.job) {
          clearActiveJobSession();
          return;
        }
        setDownloadJob(data.job);
        if (data.job.status === 'completed' || data.job.status === 'failed') {
          clearActiveJobSession();
          setIsDownloading(false);
        } else {
          setIsDownloading(true);
          startPollingForJob(restored.jobId);
        }
      })
      .catch(() => {
        // Keep appMeta displayed even if status check fails transiently
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => {
      stopDownloadPolling();
      if (searchAbortRef.current) {
        searchAbortRef.current.abort();
      }
    };
  }, []);

  const inputClass = useMemo(() => classifySearchInput(rawInput), [rawInput]);

  const performNameSearch = async (query: string, targetCountry: string, targetLang: Lang) => {
    const trimmed = query.trim();
    if (!trimmed) return;

    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
    }
    const controller = new AbortController();
    searchAbortRef.current = controller;

    stopDownloadPolling();
    clearActiveJobSession();

    setAppMeta(null);
    setLookupError(null);
    setDownloadJob(null);
    setIsDownloading(false);
    setSearchLoading(true);
    setSearchError(null);
    setActiveSearchQuery(trimmed);

    try {
      const qs = new URLSearchParams({
        q: trimmed,
        lang: targetLang,
        country: targetCountry,
      });
      const res = await fetch(`/api/search?${qs.toString()}`, {
        signal: controller.signal,
      });
      const data = (await res.json()) as { results?: AppSearchResultItem[]; error?: string };
      if (!res.ok || !Array.isArray(data.results)) {
        setSearchResults(null);
        setSearchError(data.error || t.nameSearchFailed);
      } else {
        setSearchResults(data.results);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setSearchResults(null);
      setSearchError(t.nameSearchFailed);
    } finally {
      if (searchAbortRef.current === controller) {
        setSearchLoading(false);
      }
    }
  };

  // Debounce 500ms when typing an app name (also updates cleanly on country/lang change)
  useEffect(() => {
    if (inputClass.kind === 'empty') {
      setSearchResults(null);
      setSearchError(null);
      setActiveSearchQuery('');
      return;
    }
    if (inputClass.kind !== 'name' || inputClass.query.length < 2) {
      return;
    }

    const timer = window.setTimeout(() => {
      void performNameSearch(inputClass.query, country, lang);
    }, 500);

    return () => {
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputClass, country, lang]);

  const performLookup = async (targetInput: string) => {
    const classified = classifySearchInput(targetInput);
    if (classified.kind !== 'package') {
      setLookupError(t.invalidPackage);
      setAppMeta(null);
      return;
    }

    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
    }
    stopDownloadPolling();
    clearActiveJobSession();
    setSearchLoading(false);
    setSearchError(null);
    setSearchResults(null);
    setDownloadJob(null);
    setIsDownloading(false);
    setLookupLoading(true);
    setLookupError(null);

    try {
      const res = await fetch('/api/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input: classified.packageId,
          country,
          lang,
        }),
      });
      const data = (await res.json()) as { app?: AppMetadata; error?: string };
      if (!res.ok || !data.app) {
        setAppMeta(null);
        setLookupError(data.error || 'Failed to load app metadata.');
      } else {
        setAppMeta(data.app);
        if (data.app.hasObbHint) {
          setFormat('xapk');
        }
      }
    } catch {
      setLookupError(
        lang === 'ar' ? 'تعذّر الاتصال بالخادم.' : 'Network error connecting to backend.',
      );
      setAppMeta(null);
    } finally {
      setLookupLoading(false);
    }
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setView('home');
    if (inputClass.kind === 'package') {
      void performLookup(inputClass.packageId);
    } else if (inputClass.kind === 'name') {
      void performNameSearch(inputClass.query, country, lang);
    } else {
      setLookupError(t.invalidPackage);
      setAppMeta(null);
      setSearchResults(null);
      setSearchError(null);
    }
  };

  const handleQuickExample = (pkg: string) => {
    setRawInput(pkg);
    setView('home');
    void performLookup(pkg);
  };

  const handleSelectSearchResult = (item: AppSearchResultItem) => {
    if (!item.isFree) return;
    setRawInput(item.packageId);
    setView('home');
    void performLookup(item.packageId);
  };

  const handleStartDownload = async () => {
    if (!appMeta) return;
    stopDownloadPolling();

    setIsDownloading(true);
    setDownloadJob({
      jobId: 'pending',
      packageId: appMeta.packageId,
      status: 'queued',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: null,
      stageLabelAr: 'في الانتظار',
      stageLabelEn: 'Queued',
      triedProviders: [],
      messageAr: 'في الانتظار لبدء التجهيز...',
      messageEn: 'Queued to start preparation...',
    });

    try {
      const res = await fetch('/api/download/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input: appMeta.packageId,
          arch,
          androidApi,
          country,
          deviceProfileId,
          format,
          turnstileToken,
          lang,
        }),
      });

      const data = (await res.json()) as { job?: DownloadJobEvent; error?: string };
      if (!res.ok || !data.job) {
        setIsDownloading(false);
        setDownloadJob({
          jobId: 'error',
          packageId: appMeta.packageId,
          status: 'failed',
          percent: 0,
          stageLabelAr: 'فشل',
          stageLabelEn: 'Failed',
          triedProviders: [],
          messageAr: data.error || 'فشل بدء التحميل.',
          messageEn: data.error || 'Failed to start download.',
        });
        return;
      }

      setDownloadJob(data.job);
      if (data.job.status === 'completed' || data.job.status === 'failed') {
        clearActiveJobSession();
        setIsDownloading(false);
        return;
      }

      saveActiveJobSession({
        jobId: data.job.jobId,
        packageId: appMeta.packageId,
        arch,
        androidApi,
        format,
        appMeta,
      });

      startPollingForJob(data.job.jobId);
    } catch {
      clearActiveJobSession();
      setIsDownloading(false);
      setDownloadJob({
        jobId: 'net-err',
        packageId: appMeta.packageId,
        status: 'failed',
        percent: 0,
        stageLabelAr: 'فشل',
        stageLabelEn: 'Failed',
        triedProviders: [],
        messageAr: 'تعذر الاتصال بخادم التحميل.',
        messageEn: 'Failed to reach download server.',
      });
    }
  };

  const handleCancelDownload = async () => {
    const activeJobId = downloadJob?.jobId;
    stopDownloadPolling();
    clearActiveJobSession();
    setIsDownloading(false);

    if (!activeJobId || activeJobId === 'pending' || activeJobId === 'error' || activeJobId === 'net-err') {
      setDownloadJob((prev) =>
        prev
          ? {
              ...prev,
              status: 'failed',
              percent: 0,
              stageLabelAr: 'ملغى',
              stageLabelEn: 'Cancelled',
              errorCode: 'CANCELLED',
              messageAr: 'تم إلغاء التحميل.',
              messageEn: 'Download cancelled.',
            }
          : null,
      );
      return;
    }

    try {
      const res = await fetch(`/api/download/cancel/${encodeURIComponent(activeJobId)}`, {
        method: 'POST',
      });
      const payload = (await res.json().catch(() => ({}))) as { job?: DownloadJobEvent };
      if (res.ok && payload.job) {
        setDownloadJob(payload.job);
        return;
      }
    } catch {
      // fall through to local cancelled state
    }

    setDownloadJob((prev) =>
      prev
        ? {
            ...prev,
            status: 'failed',
            percent: 0,
            stageLabelAr: 'ملغى',
            stageLabelEn: 'Cancelled',
            errorCode: 'CANCELLED',
            messageAr: 'تم إلغاء التحميل وتنظيف الملفات المؤقتة.',
            messageEn: 'Download cancelled and temporary files removed.',
          }
        : null,
    );
  };

  const scrollToSources = () => {
    setView('home');
    setTimeout(() => {
      document.getElementById('alternative-sources')?.scrollIntoView({ behavior: 'smooth' });
    }, 60);
  };

  return (
    <div className="apk-bg-canvas flex min-h-screen flex-col text-slate-100">
      {/* Top 3-Zone Navigation Bar */}
      <header className="sticky top-0 z-40 border-b border-violet-400/15 bg-[#0d0824]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-4 py-3 sm:px-6 lg:px-8">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => setView('home')}
            className="flex shrink-0 items-center gap-2.5 text-lg font-extrabold tracking-tight text-white whitespace-nowrap"
          >
            <img
              src="/assets/aistudio/apk-hub-icon-rounded_cd33fe83.png"
              alt="APK Hub"
              className="h-8 w-8 rounded-lg object-cover"
            />
            <span translate="no" className="notranslate">
              {t.brand}
            </span>
          </button>

          {/* Zone 2: Clean Single-Line Nav Links */}
          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-300 md:flex">
            <button
              type="button"
              onClick={() => setView('home')}
              className={`transition-colors whitespace-nowrap shrink-0 hover:text-white ${
                view === 'home' ? 'font-bold text-white underline decoration-violet-400 underline-offset-8' : ''
              }`}
            >
              {t.navHome}
            </button>
            <button
              type="button"
              onClick={scrollToSources}
              className="transition-colors whitespace-nowrap shrink-0 hover:text-white"
            >
              {t.navSources}
            </button>
            <button
              type="button"
              onClick={() => setView('help')}
              className={`transition-colors whitespace-nowrap shrink-0 hover:text-white ${
                view === 'help' ? 'font-bold text-white underline decoration-violet-400 underline-offset-8' : ''
              }`}
            >
              {t.navAurora} & {t.navHelp}
            </button>
            <button
              type="button"
              onClick={() => setView('legal')}
              className={`transition-colors whitespace-nowrap shrink-0 hover:text-white ${
                view === 'legal' ? 'font-bold text-white underline decoration-violet-400 underline-offset-8' : ''
              }`}
            >
              {t.navDmca}
            </button>
          </nav>

          {/* Zone 3: Language Switch & Admin Action */}
          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setLang((prev) => (prev === 'ar' ? 'en' : 'ar'))}
              className="flex h-9 min-w-[44px] items-center justify-center rounded-xl border border-violet-400/35 bg-[#150f36] px-3 text-xs font-bold text-white transition-colors hover:border-blue-400 whitespace-nowrap"
              aria-label="Toggle language"
            >
              {lang === 'ar' ? 'EN' : 'عربي'}
            </button>

            <button
              type="button"
              onClick={() => setView('admin')}
              className={`apk-primary-btn h-9 rounded-xl px-4 text-xs font-bold text-white whitespace-nowrap ${
                view === 'admin' ? 'ring-2 ring-blue-300' : ''
              }`}
            >
              {t.navAdmin}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 pt-8 pb-24 sm:px-6 lg:px-8 lg:pb-12">
        {view === 'home' && (
          <>
            {/* Wide Desktop 2-Column Hero & Result Split */}
            <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
              {/* Search & Controls Column */}
              <div className="space-y-6 lg:col-span-6">
                <div className="text-xs font-bold text-violet-300">{t.heroBadge}</div>

                <h1 className="text-3xl font-extrabold leading-tight text-white [text-wrap:balance] sm:text-5xl">
                  {t.heroTitleLine1}{' '}
                  <span className="bg-gradient-to-r from-violet-300 via-blue-300 to-indigo-200 bg-clip-text text-transparent">
                    {t.heroTitleLine2}
                  </span>
                </h1>

                <p className="max-w-xl text-sm leading-relaxed text-slate-300 sm:text-base">
                  {t.heroSubtitle}
                </p>

                {/* Search Form */}
                <form onSubmit={handleSearchSubmit} className="space-y-3">
                  <div className="flex flex-col gap-2.5 rounded-3xl border border-violet-400/25 bg-[#140e34]/90 p-2 sm:flex-row sm:items-center">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute top-1/2 start-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        dir="ltr"
                        value={rawInput}
                        onChange={(e) => setRawInput(e.target.value)}
                        placeholder={t.inputPlaceholder}
                        className="w-full bg-transparent py-3 ps-10 pe-3 text-sm text-white placeholder:text-slate-400 outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={lookupLoading}
                      className="apk-primary-btn min-h-[44px] shrink-0 rounded-2xl px-6 py-3 text-sm font-bold text-white disabled:opacity-60 whitespace-nowrap"
                    >
                      {lookupLoading ? t.searchingBtn : t.searchBtn}
                    </button>
                  </div>

                  {/* Live Input Classification Feedback */}
                  {rawInput.trim() && (
                    <div className="flex flex-wrap items-center gap-2 px-1 text-xs">
                      {inputClass.kind === 'package' ? (
                        <>
                          <span className="text-slate-400">{t.extractedLabel}</span>
                          <span
                            translate="no"
                            className="notranslate font-mono font-bold text-emerald-300"
                            dir="ltr"
                          >
                            {inputClass.packageId}
                          </span>
                        </>
                      ) : inputClass.kind === 'name' ? (
                        <>
                          <span className="text-slate-400">{t.nameSearchHintLabel}</span>
                          <span translate="no" className="notranslate font-semibold text-blue-300">
                            {inputClass.query}
                          </span>
                        </>
                      ) : (
                        <span className="text-amber-300">{t.invalidPackage}</span>
                      )}
                    </div>
                  )}
                </form>

                {/* Quick Example Free Apps */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-slate-400">{t.quickExamples}</span>
                  {QUICK_EXAMPLES.map((ex) => (
                    <button
                      key={ex.pkg}
                      type="button"
                      translate="no"
                      onClick={() => handleQuickExample(ex.pkg)}
                      className="notranslate rounded-lg border border-violet-400/20 bg-[#151038]/80 px-2.5 py-1.5 font-medium text-slate-200 transition-colors hover:border-blue-400/50 hover:text-white whitespace-nowrap"
                    >
                      {ex.label}
                    </button>
                  ))}
                </div>

                {/* Country / Region & Device Profile Quick Selectors */}
                <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="country-select"
                      className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-slate-300"
                    >
                      <Globe className="h-3.5 w-3.5 text-blue-400" />
                      <span>{t.countryLabel}</span>
                    </label>
                    <select
                      id="country-select"
                      value={country}
                      onChange={(e) => setCountry(e.target.value)}
                      className="w-full rounded-xl border border-violet-400/20 bg-[#130d32] px-3 py-2.5 text-xs font-medium text-white outline-none focus:border-blue-400"
                    >
                      {SUPPORTED_COUNTRIES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {lang === 'ar' ? c.nameAr : c.nameEn}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="device-select"
                      className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-slate-300"
                    >
                      <Smartphone className="h-3.5 w-3.5 text-violet-400" />
                      <span>{t.deviceLabel}</span>
                    </label>
                    <select
                      id="device-select"
                      value={deviceProfileId}
                      onChange={(e) => setDeviceProfileId(e.target.value)}
                      className="w-full rounded-xl border border-violet-400/20 bg-[#130d32] px-3 py-2.5 text-xs font-medium text-white outline-none focus:border-blue-400"
                    >
                      {DEVICE_PROFILES.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Active Provider Fallback Chain Indicator */}
                <div className="pt-1">
                  <div className="mb-2 text-xs font-semibold text-slate-400">
                    {t.providersOrderLabel}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                    {providersOrder.map((p, idx) => (
                      <div key={p.id} className="flex items-center gap-2">
                        <span
                          translate="no"
                          className={`notranslate rounded-lg border px-2.5 py-1 font-mono ${
                            p.enabled
                              ? 'border-violet-400/30 bg-[#16103a] text-violet-200'
                              : 'border-slate-700 bg-slate-900/50 text-slate-500 line-through'
                          }`}
                        >
                          {p.name}
                        </span>
                        {idx < providersOrder.length - 1 && (
                          <span className="text-slate-500">→</span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Result / App Inspector Column */}
              <div className="lg:col-span-6">
                <AppResultCard
                  key={appMeta?.packageId || 'inspector'}
                  lang={lang}
                  app={appMeta}
                  loading={lookupLoading}
                  error={lookupError}
                  searchLoading={searchLoading}
                  searchError={searchError}
                  searchResults={searchResults}
                  searchQuery={activeSearchQuery}
                  onSelectSearchResult={handleSelectSearchResult}
                  arch={arch}
                  setArch={setArch}
                  androidApi={androidApi}
                  setAndroidApi={setAndroidApi}
                  format={format}
                  setFormat={setFormat}
                  turnstileSiteKey={turnstileSiteKey}
                  onTurnstileToken={setTurnstileToken}
                  downloadJob={downloadJob}
                  isDownloading={isDownloading}
                  onStartDownload={() => void handleStartDownload()}
                  onCancelDownload={() => void handleCancelDownload()}
                  onOpenReport={(pkg) => setReportTargetPkg(pkg)}
                />
              </div>
            </div>

            {/* 4-Column Desktop Alternative Sources Section */}
            <AlternativeSourcesGrid
              lang={lang}
              packageId={
                appMeta?.packageId ||
                (inputClass.kind === 'package' ? inputClass.packageId : '')
              }
              appTitle={appMeta?.title || ''}
              appTitleEn={appMeta?.titleEn || ''}
            />
          </>
        )}

        {view === 'help' && (
          <HelpAndAuroraView
            lang={lang}
            country={country}
            setCountry={setCountry}
            deviceProfileId={deviceProfileId}
            setDeviceProfileId={setDeviceProfileId}
          />
        )}

        {view === 'legal' && <LegalAndDmcaView lang={lang} />}

        {view === 'admin' && (
          <AdminDashboardView lang={lang} token={adminToken} setToken={setAdminToken} />
        )}
      </main>

      {/* Quiet Legal & Disclaimer Footer */}
      <footer className="border-t border-violet-400/15 bg-[#0a061c]/80 py-6 text-xs text-slate-400">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 px-4 text-center sm:flex-row sm:px-6 sm:text-start lg:px-8">
          <p className="max-w-2xl leading-relaxed">{t.disclaimerText}</p>
          <div className="flex shrink-0 items-center gap-4 font-medium text-slate-300">
            <button type="button" onClick={() => setView('legal')} className="hover:text-white">
              {t.footerTerms}
            </button>
            <button type="button" onClick={() => setView('legal')} className="hover:text-white">
              {t.footerDmca}
            </button>
            <button
              type="button"
              onClick={() => setReportTargetPkg(appMeta?.packageId || '')}
              className="hover:text-rose-300"
            >
              {t.footerReport}
            </button>
          </div>
        </div>
      </footer>

      {/* Compact Mobile Bottom Navigation Bar */}
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-violet-400/20 bg-[#0d0824]/95 px-2 py-1.5 backdrop-blur-md md:hidden">
        <div className="grid grid-cols-4 gap-1">
          {(
            [
              { id: 'home', label: t.navHome, icon: Home, onClick: () => setView('home') },
              { id: 'sources', label: t.navSources, icon: Layers, onClick: scrollToSources },
              { id: 'help', label: t.navHelp, icon: HelpCircle, onClick: () => setView('help') },
              { id: 'admin', label: t.navAdmin, icon: Shield, onClick: () => setView('admin') },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const isActive = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-[11px] font-semibold transition-colors ${
                  isActive ? 'bg-violet-600/35 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Report / DMCA Modal */}
      {reportTargetPkg !== null && (
        <ReportModal
          lang={lang}
          initialPackageId={reportTargetPkg}
          onClose={() => setReportTargetPkg(null)}
        />
      )}
    </div>
  );
}
