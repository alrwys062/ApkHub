import { useEffect, useState } from 'react';
import { ExternalLink, Flag, Search } from 'lucide-react';
import {
  ALTERNATIVE_SOURCES,
  buildAlternativeSourceUrl,
  buildGoogleSiteSearchUrl,
} from '../../shared/alternativeSources';
import type { Lang } from '../i18n/translations';
import { TRANSLATIONS } from '../i18n/translations';

interface AlternativeSourcesGridProps {
  lang: Lang;
  packageId: string;
  appTitle?: string;
  appTitleEn?: string;
}

export function AlternativeSourcesGrid({
  lang,
  packageId,
  appTitle = '',
  appTitleEn = '',
}: AlternativeSourcesGridProps) {
  const t = TRANSLATIONS[lang];
  const isAr = lang === 'ar';
  const effectivePackageId = packageId || 'org.mozilla.firefox';
  const effectiveQuery = appTitle.trim() || effectivePackageId;
  const [verifiedMap, setVerifiedMap] = useState<
    Record<string, { ok: boolean; url: string; disabled?: boolean }> | null
  >(null);
  const [reportedMap, setReportedMap] = useState<Record<string, 'sending' | 'done' | 'error'>>({});

  useEffect(() => {
    setReportedMap({});
  }, [effectivePackageId]);

  useEffect(() => {
    const controller = new AbortController();
    const qs = new URLSearchParams({
      packageId: effectivePackageId,
      q: effectiveQuery,
    });
    if (appTitleEn.trim()) {
      qs.set('en', appTitleEn.trim());
    }

    fetch(`/api/sources/verify?${qs.toString()}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            verifiedSources?: Array<{ id: string; url: string; ok: boolean; disabled?: boolean }>;
          } | null,
        ) => {
          if (!data?.verifiedSources) return;
          const map: Record<string, { ok: boolean; url: string; disabled?: boolean }> = {};
          for (const item of data.verifiedSources) {
            map[item.id] = { ok: item.ok, url: item.url, disabled: item.disabled };
          }
          setVerifiedMap(map);
        },
      )
      .catch(() => {
        // Keep default links usable if verification endpoint cannot be reached
      });

    return () => {
      controller.abort();
    };
  }, [effectivePackageId, effectiveQuery, appTitleEn]);

  const handleReportBrokenLink = async (sourceId: string, url: string) => {
    if (reportedMap[sourceId] === 'sending' || reportedMap[sourceId] === 'done') return;
    setReportedMap((prev) => ({ ...prev, [sourceId]: 'sending' }));
    try {
      const res = await fetch('/api/sources/broken-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceId,
          packageId: effectivePackageId,
          url,
        }),
      });
      setReportedMap((prev) => ({
        ...prev,
        [sourceId]: res.ok ? 'done' : 'error',
      }));
    } catch {
      setReportedMap((prev) => ({ ...prev, [sourceId]: 'error' }));
    }
  };

  const visibleSources = ALTERNATIVE_SOURCES.filter((s) => {
    if (s.disabled) return true;
    if (verifiedMap && verifiedMap[s.id]?.ok === false) return false;
    return true;
  });

  return (
    <section id="alternative-sources" className="mt-12">
      <div className="mb-5 flex flex-col gap-1.5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-xl font-extrabold text-white sm:text-2xl">{t.sourcesTitle}</h2>
          <p className="mt-1 text-sm text-slate-300">{t.sourcesSubtitle}</p>
        </div>
        <div className="notranslate font-mono text-xs text-violet-300" dir="ltr" translate="no">
          {packageId ? (
            <span>target: {packageId}</span>
          ) : (
            <span className="text-slate-400">demo: {effectivePackageId}</span>
          )}
        </div>
      </div>

      {!packageId && <p className="mb-4 text-xs text-slate-400">{t.sourcesEmptyHint}</p>}

      {/* 4-Column Wide Desktop Grid */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        {visibleSources.map((source) => {
          const isDisabled = Boolean(source.disabled);
          const href = isDisabled
            ? ''
            : verifiedMap?.[source.id]?.url ||
              buildAlternativeSourceUrl(source, effectivePackageId, effectiveQuery, appTitleEn);
          const googleSiteUrl = buildGoogleSiteSearchUrl(source, effectivePackageId);
          const reportStatus = reportedMap[source.id];

          return (
            <div
              key={source.id}
              className={`apk-source-card flex flex-col justify-between gap-2.5 rounded-2xl px-4 py-3.5 ${
                isDisabled ? 'opacity-75' : ''
              }`}
            >
              {isDisabled ? (
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      translate="no"
                      className="notranslate flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-extrabold text-white shadow-sm"
                      style={{ backgroundColor: source.accentColor }}
                    >
                      {source.badge || source.name.slice(0, 2).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          translate="no"
                          className="notranslate truncate text-sm font-bold text-slate-300"
                        >
                          {source.name}
                        </span>
                      </div>
                      <div className="truncate text-xs text-slate-400">
                        {isAr ? source.disabledReasonAr || source.taglineAr : source.disabledReasonEn || source.taglineEn}
                      </div>
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md border border-slate-600/70 bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                    {isAr ? 'معطّل مؤقتاً' : 'Paused'}
                  </span>
                </div>
              ) : (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex items-center justify-between gap-3"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      translate="no"
                      className="notranslate flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-extrabold text-white shadow-sm"
                      style={{ backgroundColor: source.accentColor }}
                    >
                      {source.badge || source.name.slice(0, 2).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <div
                        translate="no"
                        className="notranslate truncate text-sm font-bold text-white group-hover:text-blue-200"
                      >
                        {source.name}
                      </div>
                      <div className="truncate text-xs text-slate-400">
                        {isAr ? source.taglineAr : source.taglineEn}
                      </div>
                    </div>
                  </div>
                  <ExternalLink className="h-4 w-4 shrink-0 text-slate-400 transition-colors group-hover:text-blue-300" />
                </a>
              )}

              {/* Subtle Action Strip: Google site:DOMAIN Fallback + Broken Link Report */}
              <div className="flex items-center justify-between gap-2 border-t border-violet-400/10 pt-2 text-[11px]">
                <a
                  href={googleSiteUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-slate-300 transition-colors hover:text-blue-300"
                >
                  <Search className="h-3 w-3 shrink-0" />
                  <span>{isAr ? 'بحث بديل' : 'Alt Search'}</span>
                </a>

                {!isDisabled && (
                  <button
                    type="button"
                    disabled={reportStatus === 'sending' || reportStatus === 'done'}
                    onClick={() => void handleReportBrokenLink(source.id, href)}
                    className={`inline-flex items-center gap-1 transition-colors ${
                      reportStatus === 'done'
                        ? 'text-emerald-300'
                        : reportStatus === 'error'
                          ? 'text-rose-300'
                          : 'text-slate-400 hover:text-amber-300'
                    }`}
                  >
                    <Flag className="h-3 w-3 shrink-0" />
                    <span>
                      {reportStatus === 'done'
                        ? isAr
                          ? 'تم الإبلاغ'
                          : 'Reported'
                        : reportStatus === 'sending'
                          ? isAr
                            ? 'جاري الإرسال...'
                            : 'Sending...'
                          : isAr
                            ? 'الإبلاغ عن رابط لا يعمل'
                            : 'Report broken link'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
