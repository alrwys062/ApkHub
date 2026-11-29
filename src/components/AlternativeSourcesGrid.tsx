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
}

export function AlternativeSourcesGrid({ lang, packageId }: AlternativeSourcesGridProps) {
  const t = TRANSLATIONS[lang];
  const effectivePackageId = packageId || 'org.mozilla.firefox';

  return (
    <section id="alternative-sources" className="mt-12">
      <div className="mb-5 flex flex-col gap-1.5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-xl font-extrabold text-white sm:text-2xl">{t.sourcesTitle}</h2>
          <p className="mt-1 text-sm text-slate-300">{t.sourcesSubtitle}</p>
        </div>
        <div className="font-mono text-xs text-violet-300" dir="ltr">
          {packageId ? (
            <span>target: {packageId}</span>
          ) : (
            <span className="text-slate-400">demo: {effectivePackageId}</span>
          )}
        </div>
      </div>

      {!packageId && (
        <p className="mb-4 text-xs text-slate-400">{t.sourcesEmptyHint}</p>
      )}

      {/* 4-Column Wide Desktop Grid */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        {ALTERNATIVE_SOURCES.map((source) => {
          const href = buildAlternativeSourceUrl(source, effectivePackageId);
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
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-extrabold text-white shadow-sm"
                  style={{ backgroundColor: source.accentColor }}
                >
                  {source.name.slice(0, 2).toUpperCase()}
                </span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-white group-hover:text-blue-200">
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
