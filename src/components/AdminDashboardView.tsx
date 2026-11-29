import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Ban,
  Check,
  Copy,
  Database,
  Download,
  Lock,
  LogOut,
  RefreshCw,
  Server,
  Shield,
  Trash2,
} from 'lucide-react';
import type { AdminDashboardData, DownloadLogEntry, ErrorLogEntry } from '../../shared/types';
import { SUPPORTED_COUNTRIES } from '../../shared/deviceProfiles';
import type { Lang } from '../i18n/translations';
import { formatBytes } from '../utils/packageParser';

interface AdminDashboardViewProps {
  lang: Lang;
  token: string | null;
  setToken: (token: string | null) => void;
}

type AdminTab = 'providers' | 'blocklist' | 'proxies-cache' | 'downloads' | 'logs' | 'reports';

export function AdminDashboardView({ lang, token, setToken }: AdminDashboardViewProps) {
  const isAr = lang === 'ar';

  const [statusLoading, setStatusLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [dashboard, setDashboard] = useState<AdminDashboardData | null>(null);
  const [loadingDash, setLoadingDash] = useState(false);
  const [activeTab, setActiveTab] = useState<AdminTab>('providers');

  const [blockPkg, setBlockPkg] = useState('');
  const [blockReason, setBlockReason] = useState('');
  const [defaultProxy, setDefaultProxy] = useState('');
  const [countryProxies, setCountryProxies] = useState<Record<string, string>>({});
  const [ttlHours, setTtlHours] = useState(24);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const formatSingleLog = (log: ErrorLogEntry) => {
    const pkgPart = log.packageId ? ` | Package: ${log.packageId}` : '';
    return `[${log.level.toUpperCase()}] ${log.source}${pkgPart} | ${new Date(log.timestamp).toLocaleString()}\n${log.message}`;
  };

  const formatSingleDownloadLog = (dl: DownloadLogEntry) => {
    const speedPart =
      typeof dl.avgSpeedBytesPerSec === 'number' && dl.avgSpeedBytesPerSec > 0
        ? ` | Speed: ${(dl.avgSpeedBytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`
        : '';
    const durPart =
      typeof dl.durationMs === 'number' && dl.durationMs > 0
        ? ` | Duration: ${(dl.durationMs / 1000).toFixed(1)}s`
        : '';
    return `${dl.filename} (${dl.format}, ${formatBytes(dl.sizeBytes)})\nApp: ${dl.appTitle} (${dl.packageId})\nArch: ${dl.requestedArch} -> ${dl.actualArch} | Source: ${dl.sourceUsed}${dl.fromCache ? ' (cache)' : ''}${durPart}${speedPart}\nTime: ${new Date(dl.timestamp).toLocaleString()}`;
  };

  const copyTextWithFallback = async (text: string, key: string) => {
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        copied = false;
      }
    }

    if (!copied) {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '-9999px';
      textarea.style.left = '-9999px';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      } finally {
        document.body.removeChild(textarea);
      }
    }

    if (copied) {
      setCopiedKey(key);
      setFeedbackMsg(isAr ? 'تم النسخ' : 'Copied');
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    }
  };

  const handleDownloadLogsTxt = (logs: ErrorLogEntry[]) => {
    const content = logs.map((l) => formatSingleLog(l)).join('\n\n----------------------------------------\n\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `apk-hub-error-logs-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadRejectedFile = async () => {
    if (!token || !dashboard?.lastRejectedFile) return;
    try {
      const res = await fetch('/api/admin/rejected-file/download', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        setFeedbackMsg(
          isAr
            ? 'انتهت صلاحية الملف المرفوض أو لم يعد متاحاً.'
            : 'Rejected file has expired or is no longer available.',
        );
        void fetchDashboard();
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = dashboard.lastRejectedFile.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      setFeedbackMsg(isAr ? 'تعذر تنزيل الملف المرفوض.' : 'Failed to download rejected file.');
    }
  };

  const fetchAdminStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const res = await fetch('/api/admin/status');
      const data = (await res.json()) as { needsSetup: boolean };
      setNeedsSetup(Boolean(data.needsSetup));
    } catch {
      // ignore
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const fetchDashboard = useCallback(async () => {
    if (!token) return;
    setLoadingDash(true);
    try {
      const res = await fetch('/api/admin/dashboard', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        setToken(null);
        return;
      }
      const data = (await res.json()) as AdminDashboardData;
      setDashboard(data);
      setDefaultProxy(data.proxies.defaultProxy || '');
      setCountryProxies(data.proxies.byCountry || {});
      setTtlHours(data.cacheSettings.ttlHours || 24);
    } catch {
      // ignore
    } finally {
      setLoadingDash(false);
    }
  }, [token, setToken]);

  useEffect(() => {
    void fetchAdminStatus();
  }, [fetchAdminStatus]);

  useEffect(() => {
    if (token) {
      void fetchDashboard();
    }
  }, [token, fetchDashboard]);

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      const endpoint = needsSetup ? '/api/admin/setup' : '/api/admin/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setAuthError(data.error || 'Authentication failed.');
      } else {
        setToken(data.token);
        setPassword('');
        setNeedsSetup(false);
      }
    } catch {
      setAuthError('Network error during authentication.');
    } finally {
      setAuthBusy(false);
    }
  };

  const toggleProvider = async (id: string, enabled: boolean) => {
    if (!token || id === 'gplaycli') return;
    const res = await fetch(`/api/admin/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ enabled: !enabled }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      if (err.error) setFeedbackMsg(err.error);
    }
    void fetchDashboard();
  };

  const handleAddBlock = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !blockPkg.trim()) return;
    const res = await fetch('/api/admin/blocklist', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ packageId: blockPkg.trim(), reason: blockReason.trim() }),
    });
    const data = (await res.json()) as { error?: string };
    if (!res.ok) {
      setFeedbackMsg(data.error || 'Failed to block package.');
      return;
    }
    setBlockPkg('');
    setBlockReason('');
    setFeedbackMsg(isAr ? 'تمت إضافة الحزمة لقائمة الحظر.' : 'Package added to blocklist.');
    void fetchDashboard();
  };

  const handleRemoveBlock = async (packageId: string) => {
    if (!token) return;
    await fetch(`/api/admin/blocklist/${encodeURIComponent(packageId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    void fetchDashboard();
  };

  const handleSaveProxiesAndCache = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setFeedbackMsg(null);
    const pRes = await fetch('/api/admin/proxies', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ defaultProxy, byCountry: countryProxies }),
    });
    if (!pRes.ok) {
      const err = (await pRes.json()) as { error?: string };
      setFeedbackMsg(err.error || 'Invalid proxy configuration.');
      return;
    }

    await fetch('/api/admin/cache-settings', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ttlHours: Number(ttlHours) }),
    });

    setFeedbackMsg(isAr ? 'تم حفظ إعدادات البروكسي والكاش.' : 'Proxy & Cache settings saved.');
    void fetchDashboard();
  };

  const handleCacheCleanup = async (purgeAll: boolean) => {
    if (!token) return;
    const res = await fetch('/api/admin/cache/cleanup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ purgeAll }),
    });
    const data = (await res.json()) as { removedCount?: number };
    setFeedbackMsg(
      isAr
        ? `تم حذف ${data.removedCount ?? 0} ملف(ات) من الكاش.`
        : `Removed ${data.removedCount ?? 0} cache entries.`,
    );
    void fetchDashboard();
  };

  const handleClearLogs = async () => {
    if (!token) return;
    await fetch('/api/admin/logs', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    void fetchDashboard();
  };

  const handleClearDownloadLogs = async () => {
    if (!token) return;
    await fetch('/api/admin/download-logs', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    void fetchDashboard();
  };

  const handleClearBrokenSources = async (sourceId?: string) => {
    if (!token) return;
    const url = sourceId
      ? `/api/admin/broken-sources/${encodeURIComponent(sourceId)}`
      : '/api/admin/broken-sources';
    await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    void fetchDashboard();
  };

  const handleResolveReport = async (id: string, packageId?: string) => {
    if (!token) return;
    if (packageId) {
      await fetch('/api/admin/blocklist', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ packageId, reason: 'DMCA / Abuse Report' }),
      });
    }
    await fetch(`/api/admin/reports/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ status: 'resolved' }),
    });
    void fetchDashboard();
  };

  if (!token) {
    return (
      <div className="mx-auto max-w-md py-8">
        <div className="apk-surface-card rounded-3xl p-7">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-violet-600/30 text-violet-200">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-extrabold text-white">
                {needsSetup
                  ? isAr
                    ? 'إعداد كلمة مرور الأدمن لأول مرة'
                    : 'Claim Admin Password (First Run)'
                  : isAr
                    ? 'تسجيل دخول لوحة الأدمن'
                    : 'Admin Console Login'}
              </h1>
              <p className="text-xs text-slate-400">
                {needsSetup
                  ? isAr
                    ? 'لم يتم ضبط ADMIN_PASSWORD في البيئة. اختر كلمة مرور قوية (8+ أحرف).'
                    : 'ADMIN_PASSWORD is not set in env. Set an initial admin password (8+ chars).'
                  : isAr
                    ? 'أدخل كلمة المرور لإدارة المصادر والحظر والبروكسي.'
                    : 'Authenticate to manage providers, blocklist, proxies & cache.'}
              </p>
            </div>
          </div>

          {statusLoading ? (
            <div className="mt-6 h-24 animate-pulse rounded-2xl bg-violet-500/15" />
          ) : (
            <form onSubmit={handleAuthSubmit} className="mt-6 space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  {isAr ? 'كلمة المرور' : 'Admin Password'}
                </label>
                <input
                  type="password"
                  required
                  minLength={needsSetup ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full rounded-xl border border-violet-400/25 bg-[#120d30] px-4 py-3 text-sm text-white outline-none focus:border-blue-400"
                />
              </div>

              {authError && <p className="text-xs font-semibold text-rose-300">{authError}</p>}

              <button
                type="submit"
                disabled={authBusy}
                className="apk-primary-btn w-full rounded-2xl py-3 text-sm font-bold text-white disabled:opacity-60"
              >
                {authBusy
                  ? isAr
                    ? 'جاري التحقق...'
                    : 'Authenticating...'
                  : needsSetup
                    ? isAr
                      ? 'حفظ كلمة المرور والدخول'
                      : 'Claim Password & Enter'
                    : isAr
                      ? 'دخول'
                      : 'Sign In'}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-white">
            {isAr ? 'لوحة تحكم الأدمن — APK Hub' : 'APK Hub Admin Console'}
          </h1>
          <p className="text-xs text-slate-400">
            {isAr
              ? 'إدارة المصادر، قائمة الحظر، البروكسي الإقليمي، الكاش 24 ساعة، وسجل الأخطاء.'
              : 'Manage providers, package blocklist, country proxies, 24h cache & error logs.'}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void fetchDashboard()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/25 bg-[#140f36] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-violet-500/20"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingDash ? 'animate-spin' : ''}`} />
            <span>{isAr ? 'تحديث' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (token) {
                void fetch('/api/admin/logout', {
                  method: 'POST',
                  headers: { Authorization: `Bearer ${token}` },
                }).catch(() => {});
              }
              setToken(null);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/20"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>{isAr ? 'خروج' : 'Logout'}</span>
          </button>
        </div>
      </div>

      {feedbackMsg && (
        <div className="rounded-2xl border border-blue-400/30 bg-blue-500/15 px-4 py-3 text-xs font-semibold text-blue-200">
          {feedbackMsg}
        </div>
      )}

      {/* Stats Grid */}
      {dashboard && (
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: isAr ? 'عمليات البحث' : 'Lookups', val: dashboard.stats.totalLookups },
            { label: isAr ? 'التحميلات' : 'Downloads', val: dashboard.stats.totalDownloads },
            { label: isAr ? 'إصابات الكاش' : 'Cache Hits', val: dashboard.stats.cacheHits },
            { label: isAr ? 'رفض مدفوع' : 'Paid Rejected', val: dashboard.stats.paidRejected },
            { label: isAr ? 'محاولات محظورة' : 'Blocked Hits', val: dashboard.stats.blockedAttempts },
            {
              label: isAr ? 'حجم الكاش' : 'Cache Size',
              val: `${dashboard.stats.cacheCount} (${formatBytes(dashboard.stats.cacheTotalBytes)})`,
            },
          ].map((stat) => (
            <div key={stat.label} className="apk-surface-card rounded-2xl p-4">
              <div className="text-xs text-slate-400">{stat.label}</div>
              <div className="mt-1 text-lg font-extrabold text-white tabular-nums">{stat.val}</div>
            </div>
          ))}
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-violet-400/15 pb-3">
        {(
          [
            { id: 'providers', label: isAr ? 'المصادر (Providers)' : 'Providers', icon: Server },
            { id: 'blocklist', label: isAr ? 'قائمة الحظر' : 'Blocklist', icon: Ban },
            { id: 'proxies-cache', label: isAr ? 'البروكسي والكاش' : 'Proxy & Cache', icon: Database },
            { id: 'downloads', label: isAr ? 'سجل التحميلات' : 'Download Logs', icon: Download },
            { id: 'logs', label: isAr ? 'سجل الأخطاء' : 'Error Logs', icon: Shield },
            { id: 'reports', label: isAr ? 'بلاغات DMCA' : 'Reports & DMCA', icon: Trash2 },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-colors whitespace-nowrap ${
                active
                  ? 'bg-violet-600 text-white'
                  : 'border border-violet-400/20 bg-[#140f36]/70 text-slate-300 hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {dashboard && activeTab === 'providers' && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {dashboard.providers.map((p) => {
            const isPermanentDisabled = p.id === 'gplaycli';
            return (
              <div key={p.id} className="apk-surface-card flex flex-col justify-between rounded-2xl p-5">
                <div>
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono text-xs font-bold text-violet-300">#{p.priority}</span>
                      <h3 translate="no" className="notranslate text-base font-bold text-white">
                        {p.name}
                      </h3>
                    </div>
                    <button
                      type="button"
                      disabled={isPermanentDisabled}
                      onClick={() => void toggleProvider(p.id, p.enabled)}
                      className={`rounded-xl px-3 py-1.5 text-xs font-bold transition-colors ${
                        isPermanentDisabled
                          ? 'cursor-not-allowed border border-slate-700 bg-slate-800/70 text-slate-400 opacity-75'
                          : p.enabled
                            ? 'border border-emerald-500/35 bg-emerald-500/20 text-emerald-300'
                            : 'border border-slate-600 bg-slate-700/40 text-slate-300'
                      }`}
                    >
                      {isPermanentDisabled
                        ? isAr
                          ? 'disabled (نهائياً)'
                          : 'disabled'
                        : p.enabled
                          ? isAr
                            ? 'مفعّل'
                            : 'Enabled'
                          : isAr
                            ? 'معطّل'
                            : 'Disabled'}
                    </button>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-slate-300">
                    {isAr ? p.descriptionAr : p.descriptionEn}
                  </p>
                </div>
                <div className="mt-4 flex items-center justify-between border-t border-violet-400/15 pt-3 text-[11px]">
                  <span translate="no" className="notranslate text-slate-400">
                    {p.sourcesLabel}
                  </span>
                  <span className={p.binaryAvailable ? 'text-emerald-300' : 'text-amber-300'}>
                    {p.id === 'gplaycli'
                      ? isAr
                        ? 'معطّل'
                        : 'Disabled'
                      : p.id === 'google-play' && !p.binaryAvailable
                        ? isAr
                          ? 'بانتظار GOOGLE_EMAIL / AAS_TOKEN'
                          : 'Needs GOOGLE_EMAIL & AAS_TOKEN'
                        : p.binaryAvailable
                          ? isAr
                            ? 'جاهز في الخادم'
                            : 'Available in Runtime'
                          : isAr
                            ? 'متاح داخل Docker'
                            : 'Available in Docker'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {dashboard && activeTab === 'blocklist' && (
        <div className="apk-surface-card space-y-5 rounded-3xl p-6">
          <form onSubmit={handleAddBlock} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              type="text"
              required
              dir="ltr"
              value={blockPkg}
              onChange={(e) => setBlockPkg(e.target.value)}
              placeholder="com.blocked.package"
              className="rounded-xl border border-violet-400/25 bg-[#120d30] px-3.5 py-2.5 font-mono text-sm text-white outline-none focus:border-blue-400"
            />
            <input
              type="text"
              value={blockReason}
              onChange={(e) => setBlockReason(e.target.value)}
              placeholder={isAr ? 'سبب الحظر (DMCA / مدفوع / إساءة)' : 'Reason (DMCA / Paid / Abuse)'}
              className="rounded-xl border border-violet-400/25 bg-[#120d30] px-3.5 py-2.5 text-sm text-white outline-none focus:border-blue-400"
            />
            <button type="submit" className="apk-primary-btn rounded-xl px-4 py-2.5 text-sm font-bold text-white">
              {isAr ? 'حظر الحزمة' : 'Block Package'}
            </button>
          </form>

          {dashboard.blockedPackages.length === 0 ? (
            <p className="text-sm text-slate-400">
              {isAr ? 'لا توجد حزم محظورة حالياً.' : 'No packages are currently blocked.'}
            </p>
          ) : (
            <div className="divide-y divide-violet-400/15">
              {dashboard.blockedPackages.map((item) => (
                <div key={item.packageId} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <div>
                    <div className="font-mono font-bold text-white" dir="ltr">
                      {item.packageId}
                    </div>
                    <div className="text-xs text-slate-400">
                      {item.reason} · {new Date(item.blockedAt).toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRemoveBlock(item.packageId)}
                    className="rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20"
                  >
                    {isAr ? 'إلغاء الحظر' : 'Unblock'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {dashboard && activeTab === 'proxies-cache' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form
            onSubmit={handleSaveProxiesAndCache}
            className="apk-surface-card space-y-4 rounded-3xl p-6 lg:col-span-6"
          >
            <h3 className="text-base font-bold text-white">
              {isAr ? 'إعدادات Proxy حسب الدولة والكاش' : 'Country Proxies & Cache TTL'}
            </h3>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-300">
                {isAr ? 'مدة حفظ الكاش (ساعات)' : 'Cache TTL (Hours)'}
              </label>
              <input
                type="number"
                min={1}
                max={168}
                value={ttlHours}
                onChange={(e) => setTtlHours(Number(e.target.value))}
                className="w-full rounded-xl border border-violet-400/25 bg-[#120d30] px-3.5 py-2 text-sm text-white tabular-nums outline-none focus:border-blue-400"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-300">
                Default Proxy {dashboard.proxies.envOverrides.DEFAULT ? '(overridden by .env)' : ''}
              </label>
              <input
                type="url"
                dir="ltr"
                value={defaultProxy}
                onChange={(e) => setDefaultProxy(e.target.value)}
                placeholder="http://user:pass@proxy:8080"
                className="w-full rounded-xl border border-violet-400/25 bg-[#120d30] px-3.5 py-2 font-mono text-xs text-white outline-none focus:border-blue-400"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {SUPPORTED_COUNTRIES.slice(0, 6).map((c) => (
                <div key={c.code}>
                  <label className="mb-1 block text-xs text-slate-400">
                    PROXY_{c.code} {dashboard.proxies.envOverrides[c.code] ? '(env)' : ''}
                  </label>
                  <input
                    type="url"
                    dir="ltr"
                    value={countryProxies[c.code] || ''}
                    onChange={(e) =>
                      setCountryProxies((prev) => ({ ...prev, [c.code]: e.target.value }))
                    }
                    placeholder="http://host:port"
                    className="w-full rounded-xl border border-violet-400/20 bg-[#120d30] px-3 py-2 font-mono text-xs text-white outline-none focus:border-blue-400"
                  />
                </div>
              ))}
            </div>

            <button type="submit" className="apk-primary-btn w-full rounded-xl py-2.5 text-sm font-bold text-white">
              {isAr ? 'حفظ الإعدادات' : 'Save Configuration'}
            </button>
          </form>

          <div className="apk-surface-card space-y-4 rounded-3xl p-6 lg:col-span-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-bold text-white">
                {isAr ? 'الملفات المخزنة مؤقتاً (24 ساعة)' : 'Cached Files (24h)'}
              </h3>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleCacheCleanup(false)}
                  className="rounded-lg border border-violet-400/25 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-violet-500/20"
                >
                  {isAr ? 'تنظيف المنتهي' : 'Clean Expired'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCacheCleanup(true)}
                  className="rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20"
                >
                  {isAr ? 'تفريغ الكل' : 'Purge All'}
                </button>
              </div>
            </div>

            {dashboard.cacheEntries.length === 0 ? (
              <p className="text-sm text-slate-400">
                {isAr ? 'لا توجد ملفات في الكاش حالياً.' : 'Cache is currently empty.'}
              </p>
            ) : (
              <div className="max-h-80 space-y-2.5 overflow-y-auto pr-1">
                {dashboard.cacheEntries.map((c) => (
                  <div
                    key={c.cacheKey}
                    className="rounded-xl border border-violet-400/15 bg-[#100c2a] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between font-bold text-white">
                      <span className="font-mono" dir="ltr">
                        {c.filename}
                      </span>
                      <span className="tabular-nums text-emerald-300">{formatBytes(c.sizeBytes)}</span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-400" dir="ltr">
                      SHA256: {c.sha256.slice(0, 24)}... · {c.providerUsed}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {dashboard && activeTab === 'downloads' && (
        <div className="apk-surface-card rounded-3xl p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-bold text-white">
              {isAr ? 'سجل التحميلات النهائي' : 'Download History & Final Filenames'}
            </h3>
            <button
              type="button"
              onClick={() => void handleClearDownloadLogs()}
              className="rounded-lg border border-violet-400/25 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-violet-500/20"
            >
              {isAr ? 'مسح السجل' : 'Clear History'}
            </button>
          </div>
          {!dashboard.downloadLogs || dashboard.downloadLogs.length === 0 ? (
            <p className="text-sm text-slate-400">
              {isAr ? 'لا توجد تحميلات مسجلة بعد.' : 'No downloads recorded yet.'}
            </p>
          ) : (
            <div className="max-h-96 space-y-2 overflow-y-auto">
              {dashboard.downloadLogs.map((dl) => (
                <div
                  key={dl.id}
                  className="rounded-xl border border-violet-400/15 bg-[#0f0b27] p-3 text-xs select-text"
                  style={{ userSelect: 'text' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span translate="no" className="notranslate font-mono font-bold text-emerald-300" dir="ltr">
                      {dl.filename}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        <span translate="no" className="notranslate">
                          {dl.format}
                        </span>{' '}
                        · {formatBytes(dl.sizeBytes)} · {new Date(dl.timestamp).toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyTextWithFallback(formatSingleDownloadLog(dl), `dl-${dl.id}`)}
                        className="inline-flex items-center gap-1 rounded-md border border-violet-400/25 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-violet-500/20"
                      >
                        {copiedKey === `dl-${dl.id}` ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>
                          {copiedKey === `dl-${dl.id}`
                            ? isAr
                              ? 'تم النسخ'
                              : 'Copied'
                            : isAr
                              ? 'نسخ'
                              : 'Copy'}
                        </span>
                      </button>
                    </div>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-300">
                    <span translate="no" className="notranslate">
                      {dl.appTitle}
                    </span>
                    <span translate="no" className="notranslate font-mono text-slate-400" dir="ltr">
                      ({dl.packageId})
                    </span>
                    <span translate="no" className="notranslate font-mono text-blue-300" dir="ltr">
                      arch: {dl.requestedArch} → {dl.actualArch}
                    </span>
                    <span translate="no" className="notranslate font-mono text-violet-300" dir="ltr">
                      source: {dl.sourceUsed} {dl.fromCache ? '(cache)' : ''}
                    </span>
                    {typeof dl.durationMs === 'number' && dl.durationMs > 0 && (
                      <span translate="no" className="notranslate font-mono text-emerald-300 tabular-nums" dir="ltr">
                        {(dl.durationMs / 1000).toFixed(1)}s
                        {typeof dl.avgSpeedBytesPerSec === 'number' && dl.avgSpeedBytesPerSec > 0
                          ? ` · ${(dl.avgSpeedBytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`
                          : ''}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {dashboard && activeTab === 'logs' && (
        <div className="apk-surface-card rounded-3xl p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-bold text-white">
              {isAr ? 'سجل الأخطاء والمحاولات' : 'Provider & System Error Logs'}
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              {dashboard.errorLogs.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const allText = dashboard.errorLogs
                        .map((l) => formatSingleLog(l))
                        .join('\n\n----------------------------------------\n\n');
                      void copyTextWithFallback(allText, '__ALL__');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-violet-400/25 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-violet-500/20"
                  >
                    {copiedKey === '__ALL__' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {copiedKey === '__ALL__'
                        ? isAr
                          ? 'تم النسخ'
                          : 'Copied'
                        : isAr
                          ? 'نسخ الكل'
                          : 'Copy All'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDownloadLogsTxt(dashboard.errorLogs)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-violet-400/25 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-violet-500/20"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{isAr ? 'تحميل كملف txt' : 'Download .txt'}</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => void handleClearLogs()}
                className="rounded-lg border border-violet-400/25 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-violet-500/20"
              >
                {isAr ? 'مسح السجل' : 'Clear Logs'}
              </button>
            </div>
          </div>
          {dashboard.lastRejectedFile && (
            <div className="mb-4 flex flex-col justify-between gap-3 rounded-2xl border border-amber-400/30 bg-amber-500/10 p-4 text-xs sm:flex-row sm:items-center">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 font-bold text-amber-200">
                  <span>
                    {isAr
                      ? 'آخر ملف مرفوض (متاح للفحص 10 دقائق)'
                      : 'Last Rejected File (Kept 10m for Inspection)'}
                  </span>
                  <span translate="no" className="notranslate font-mono text-white" dir="ltr">
                    {dashboard.lastRejectedFile.filename}
                  </span>
                  <span className="font-mono text-[11px] text-amber-300 tabular-nums">
                    ({formatBytes(dashboard.lastRejectedFile.sizeBytes)})
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-200">
                  <span translate="no" className="notranslate font-mono" dir="ltr">
                    {dashboard.lastRejectedFile.packageId}
                  </span>
                  <span translate="no" className="notranslate font-mono text-slate-300" dir="ltr">
                    source: {dashboard.lastRejectedFile.source}
                  </span>
                  {dashboard.lastRejectedFile.libArchs.length > 0 && (
                    <span translate="no" className="notranslate font-mono text-blue-200" dir="ltr">
                      lib/: {dashboard.lastRejectedFile.libArchs.join(', ')}
                    </span>
                  )}
                  <span className="text-amber-100">
                    {dashboard.lastRejectedFile.reason}
                  </span>
                  <span className="text-slate-400">
                    {isAr ? 'ينتهي:' : 'Expires:'}{' '}
                    {new Date(dashboard.lastRejectedFile.expiresAt).toLocaleTimeString()}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleDownloadRejectedFile()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-amber-400/40 bg-[#151038]/90 px-3.5 py-2 text-xs font-bold text-amber-100 hover:bg-amber-500/20 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{isAr ? 'تنزيل للفحص' : 'Download to Inspect'}</span>
              </button>
            </div>
          )}

          {dashboard.errorLogs.length === 0 ? (
            <p className="text-sm text-slate-400">{isAr ? 'السجل فارغ.' : 'No error logs recorded.'}</p>
          ) : (
            <div className="max-h-96 space-y-2 overflow-y-auto">
              {dashboard.errorLogs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-xl border border-violet-400/15 bg-[#0f0b27] p-3 text-xs select-text"
                  style={{ userSelect: 'text' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-400">
                    <span
                      translate="no"
                      className="notranslate select-text"
                      style={{ userSelect: 'text' }}
                    >
                      [{log.level.toUpperCase()}] {log.source} {log.packageId ? `· ${log.packageId}` : ''}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="select-text" style={{ userSelect: 'text' }}>
                        {new Date(log.timestamp).toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyTextWithFallback(formatSingleLog(log), log.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-violet-400/25 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-violet-500/20"
                      >
                        {copiedKey === log.id ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>
                          {copiedKey === log.id
                            ? isAr
                              ? 'تم النسخ'
                              : 'Copied'
                            : isAr
                              ? 'نسخ'
                              : 'Copy'}
                        </span>
                      </button>
                    </div>
                  </div>
                  <p
                    translate="no"
                    className="notranslate mt-1.5 whitespace-pre-line font-mono text-[11px] text-slate-200 select-text"
                    style={{ userSelect: 'text' }}
                  >
                    {log.message}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {dashboard && activeTab === 'reports' && (
        <div className="space-y-6">
          {/* Frequently Reported Broken Alternative Sources */}
          <div className="apk-surface-card rounded-3xl p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-base font-bold text-white">
                {isAr ? 'المصادر البديلة المبلّغ عنها كثيراً' : 'Frequently Reported Broken Sources'}
              </h3>
              {dashboard.brokenSourceSummary && dashboard.brokenSourceSummary.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearBrokenSources()}
                  className="rounded-lg border border-violet-400/25 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-violet-500/20"
                >
                  {isAr ? 'مسح الكل' : 'Clear All'}
                </button>
              )}
            </div>

            {!dashboard.brokenSourceSummary || dashboard.brokenSourceSummary.length === 0 ? (
              <p className="text-sm text-slate-400">
                {isAr ? 'لا توجد بلاغات عن روابط بديلة معطلة حالياً.' : 'No broken alternative source reports yet.'}
              </p>
            ) : (
              <div className="space-y-2.5">
                {dashboard.brokenSourceSummary.map((item) => (
                  <div
                    key={item.sourceId}
                    className="flex flex-col justify-between gap-3 rounded-2xl border border-violet-400/15 bg-[#100c2a] p-4 sm:flex-row sm:items-center"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2.5 text-xs">
                        <span translate="no" className="notranslate font-bold text-white">
                          {item.sourceName}
                        </span>
                        <span className="rounded-md bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-300 tabular-nums">
                          {item.count} {isAr ? 'بلاغ' : item.count === 1 ? 'report' : 'reports'}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {new Date(item.lastReportedAt).toLocaleString()}
                        </span>
                      </div>
                      {item.recentPackages.length > 0 && (
                        <div
                          translate="no"
                          dir="ltr"
                          className="notranslate mt-1 font-mono text-[11px] text-slate-300"
                        >
                          {item.recentPackages.join(', ')}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleClearBrokenSources(item.sourceId)}
                      className="shrink-0 rounded-xl border border-violet-400/25 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-violet-500/20"
                    >
                      {isAr ? 'مسح' : 'Clear'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* User Reports & DMCA Notices */}
          <div className="apk-surface-card rounded-3xl p-6">
            <h3 className="mb-4 text-base font-bold text-white">
              {isAr ? 'بلاغات المستخدمين وطلبات DMCA' : 'User Reports & DMCA Notices'}
            </h3>
            {dashboard.reports.length === 0 ? (
              <p className="text-sm text-slate-400">
                {isAr ? 'لا توجد بلاغات حالياً.' : 'No reports submitted.'}
              </p>
            ) : (
              <div className="space-y-3">
                {dashboard.reports.map((rep) => (
                  <div
                    key={rep.id}
                    className="flex flex-col justify-between gap-3 rounded-2xl border border-violet-400/15 bg-[#100c2a] p-4 sm:flex-row sm:items-center"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-bold text-white" dir="ltr">
                          {rep.packageId}
                        </span>
                        <span className="text-amber-300">[{rep.type}]</span>
                        <span className={rep.status === 'resolved' ? 'text-emerald-400' : 'text-rose-300'}>
                          {rep.status}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-300">{rep.details}</p>
                      {rep.email && (
                        <div className="mt-1 font-mono text-[11px] text-slate-400">{rep.email}</div>
                      )}
                    </div>

                    {rep.status === 'open' && (
                      <div className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          onClick={() => void handleResolveReport(rep.id, rep.packageId)}
                          className="rounded-xl bg-rose-600/80 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-600"
                        >
                          {isAr ? 'حظر وإغلاق' : 'Block & Resolve'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleResolveReport(rep.id)}
                          className="rounded-xl border border-violet-400/25 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-violet-500/20"
                        >
                          {isAr ? 'إغلاق' : 'Dismiss'}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
