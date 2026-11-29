import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import {
  ALTERNATIVE_SOURCES,
  buildAlternativeSourceUrl,
} from '../../shared/alternativeSources';
import type { Lang } from '../i18n/translations';
import { TRANSLATIONS } from '../i18n/translations';

interface AlternativeSourcesGridProps {
  lang: Lang;
  packageId: string;
  appTitle?: string;
}

export function AlternativeSourcesGrid({
  lang,
  packageId,
  appTitle = '',
}: AlternativeSourcesGridProps) {
  const t = TRANSLATIONS[lang];
  const effectivePackageId = packageId || 'org.mozilla.firefox';
  const effectiveQuery = appTitle.trim() || effectivePackageId;
  const [verifiedMap, setVerifiedMap] = useState<Record<string, { ok: boolean; url: string }> | null>(
    null,
  );

  useEffect(() => {
    const controller = new AbortController();
    const qs = new URLSearchParams({
      packageId: effectivePackageId,
      q: effectiveQuery,
    });

    fetch(`/api/sources/verify?${qs.toString()}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { verifiedSources?: Array<{ id: string; url: string; ok: boolean }> } | null) => {
        if (!data?.verifiedSources) return;
        const map: Record<string, { ok: boolean; url: string }> = {};
        for (const item of data.verifiedSources) {
          map[item.id] = { ok: item.ok, url: item.url };
        }
        setVerifiedMap(map);
      })
      .catch(() => {
        // Keep default links usable if verification endpoint cannot be reached
      });

    return () => {
      controller.abort();
    };
  }, [effectivePackageId, effectiveQuery]);

  const visibleSources = verifiedMap
    ? ALTERNATIVE_SOURCES.filter((s) => verifiedMap[s.id]?.ok !== false)
    : ALTERNATIVE_SOURCES;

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
          const href =
            verifiedMap?.[source.id]?.url ||
            buildAlternativeSourceUrl(source, effectivePackageId, effectiveQuery);
          return (
            <a
              key={source.id}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="apk-source-card group flex items-center justify-between gap-3 rounded-2xl px-4 py-3.5"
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
                    {lang === 'ar' ? source.taglineAr : source.taglineEn}
                  </div>
                </div>
              </div>
              <ExternalLink className="h-4 w-4 shrink-0 text-slate-400 transition-colors group-hover:text-blue-300" />
            </a>
          );
        })}
      </div>
    </section>
  );
}
