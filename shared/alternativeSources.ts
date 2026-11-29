export interface AlternativeSourceConfig {
  id: string;
  name: string;
  domain: string;
  badge: string;
  taglineAr: string;
  taglineEn: string;
  accentColor: string;
  urlTemplates: string[];
  disabled?: boolean;
  disabledReasonAr?: string;
  disabledReasonEn?: string;
  notesAr: string;
  notesEn: string;
}

/**
 * Editable configuration for Alternative APK Sources.
 * Ordered URL templates per site (`urlTemplates`), evaluated by priority:
 * - {pkg}     : Android package ID (preferred wherever supported)
 * - {name_en} : English app title from Google Play (hl=en)
 * - {name}    : Localized/fallback app title (used ONLY as last resort)
 */
export const ALTERNATIVE_SOURCES: AlternativeSourceConfig[] = [
  {
    id: 'apkcombo',
    name: 'APKCombo',
    domain: 'apkcombo.com',
    badge: 'AC',
    taglineAr: 'تحميل APK و XAPK سريع',
    taglineEn: 'Fast APK & XAPK mirror',
    accentColor: '#7c3aed',
    urlTemplates: [
      'https://apkcombo.com/apk-downloader/?q={pkg}',
      'https://apkcombo.com/search/{name_en}',
      'https://apkcombo.com/search/{pkg}',
      'https://apkcombo.com/search/{name}',
    ],
    notesAr: 'يدعم اختيار المعمارية وإصدار أندرويد',
    notesEn: 'Supports architecture & Android version selection',
  },
  {
    id: 'apkcube',
    name: 'APKCube',
    domain: 'apkcube.com',
    badge: 'CB',
    taglineAr: 'أرشيف APK و XAPK موثق التوقيع',
    taglineEn: 'Signature-verified APK & XAPK mirror',
    accentColor: '#4f46e5',
    urlTemplates: [
      'https://apkcube.com/search?q={pkg}',
      'https://apkcube.com/search?q={name_en}',
      'https://apkcube.com/search?q={name}',
    ],
    notesAr: 'تطبيقات وألعاب أندرويد مجانية بتحقق التوقيع',
    notesEn: 'Free Android APK & XAPK catalog with signature checks',
  },
  {
    id: 'apkpure',
    name: 'APKPure',
    domain: 'apkpure.com',
    badge: 'AP',
    taglineAr: 'أرشيف موثوق للتطبيقات',
    taglineEn: 'Trusted APK/XAPK archive',
    accentColor: '#2563eb',
    urlTemplates: [
      'https://apkpure.com/search?q={pkg}',
      'https://apkpure.com/search?q={name_en}',
      'https://apkpure.com/search?q={name}',
    ],
    notesAr: 'إصدارات قديمة وجديدة بتوقيع أصلي',
    notesEn: 'Historical and latest signed builds',
  },
  {
    id: 'uptodown',
    name: 'Uptodown',
    domain: 'uptodown.com',
    badge: 'UP',
    taglineAr: 'معطّل مؤقتاً لإعادة بناء نمط الروابط',
    taglineEn: 'Temporarily disabled while rebuilding URL pattern',
    accentColor: '#475569',
    urlTemplates: [],
    disabled: true,
    disabledReasonAr: 'معطّل مؤقتاً حتى تحديث نمط الروابط',
    disabledReasonEn: 'Temporarily disabled pending new URL pattern',
    notesAr: 'سيتم تفعيله بعد اعتماد النمط الجديد للروابط',
    notesEn: 'Will be re-enabled once the new link pattern is configured',
  },
  {
    id: 'apkmirror',
    name: 'APKMirror',
    domain: 'apkmirror.com',
    badge: 'AM',
    taglineAr: 'توقيعات متحقق منها',
    taglineEn: 'Cryptographically verified',
    accentColor: '#8b5cf6',
    urlTemplates: [
      'https://www.apkmirror.com/?post_type=app_release&searchtype=app&s={pkg}',
      'https://www.apkmirror.com/?post_type=app_release&searchtype=apk&s={name_en}',
      'https://www.apkmirror.com/?post_type=app_release&searchtype=apk&s={name}',
    ],
    notesAr: 'فحص يدوي لتوقيع المطور الرسمي',
    notesEn: 'Manually verified developer signatures',
  },
  {
    id: 'aptoide',
    name: 'Aptoide',
    domain: 'aptoide.com',
    badge: 'AT',
    taglineAr: 'مستودعات مجتمعية مفتوحة',
    taglineEn: 'Community repositories',
    accentColor: '#6366f1',
    urlTemplates: [
      'https://en.aptoide.com/search?query={pkg}&type=apps',
      'https://en.aptoide.com/search?query={name_en}&type=apps',
      'https://en.aptoide.com/search?query={name}',
    ],
    notesAr: 'تحقق من علامة Trusted قبل التثبيت',
    notesEn: 'Check the Trusted badge before installing',
  },
  {
    id: 'fdroid',
    name: 'F-Droid',
    domain: 'f-droid.org',
    badge: 'FD',
    taglineAr: 'تطبيقات حرة ومفتوحة المصدر',
    taglineEn: 'Free & Open Source (FOSS)',
    accentColor: '#60a5fa',
    urlTemplates: [
      'https://f-droid.org/packages/{pkg}/',
      'https://search.f-droid.org/?q={pkg}',
      'https://search.f-droid.org/?q={name_en}',
      'https://search.f-droid.org/?q={name}',
    ],
    notesAr: 'مبني من الشيفرة المصدرية بدون تتبع',
    notesEn: 'Reproducible builds from source code',
  },
  {
    id: 'apkmonk',
    name: 'APKMonk',
    domain: 'apkmonk.com',
    badge: 'MK',
    taglineAr: 'روابط APK و OBB للألعاب',
    taglineEn: 'APK & game OBB archive',
    accentColor: '#7c3aed',
    urlTemplates: [
      'https://www.apkmonk.com/app/{pkg}/',
      'https://www.apkmonk.com/search?q={pkg}',
      'https://www.apkmonk.com/search?q={name_en}',
      'https://www.apkmonk.com/search?q={name}',
    ],
    notesAr: 'مفيد للألعاب الكبيرة مع ملفات OBB',
    notesEn: 'Helpful for games with OBB expansion files',
  },
  {
    id: 'apkfab',
    name: 'APKFab',
    domain: 'apkfab.com',
    badge: 'AF',
    taglineAr: 'نسخ محدثة مباشرة',
    taglineEn: 'Direct clean builds',
    accentColor: '#2563eb',
    urlTemplates: [
      'https://apkfab.com/search?q={pkg}',
      'https://apkfab.com/search?q={name_en}',
      'https://apkfab.com/search?q={name}',
    ],
    notesAr: 'بحث سريع بالاسم أو معرف الحزمة',
    notesEn: 'Fast lookup by app name or package ID',
  },
  {
    id: 'evozi',
    name: 'Evozi',
    domain: 'apps.evozi.com',
    badge: 'EV',
    taglineAr: 'مولّد روابط Google Play',
    taglineEn: 'Play Store APK generator',
    accentColor: '#8b5cf6',
    urlTemplates: [
      'https://apps.evozi.com/apk-downloader/?id={pkg}',
    ],
    notesAr: 'توليد رابط مباشر من خوادم Google Play',
    notesEn: 'On-demand direct Play link generator',
  },
  {
    id: 'apksupport',
    name: 'APKSupport',
    domain: 'apk.support',
    badge: 'AS',
    taglineAr: 'تنزيل مخصص للمعمارية',
    taglineEn: 'Custom ABI & DPI fetcher',
    accentColor: '#3b82f6',
    urlTemplates: [
      'https://apk.support/app/{pkg}',
      'https://apk.support/search?q={pkg}',
      'https://apk.support/search?q={name_en}',
      'https://apk.support/search?q={name}',
    ],
    notesAr: 'خيارات دقيقة للـ ABI وإصدار النظام',
    notesEn: 'Granular ABI and SDK target options',
  },
  {
    id: 'apkdone',
    name: 'APKdone',
    domain: 'apkdone.com',
    badge: 'AD',
    taglineAr: 'دليل تطبيقات وألعاب مجانية',
    taglineEn: 'Apps & games catalog',
    accentColor: '#6366f1',
    urlTemplates: [
      'https://apkdone.com/?s={pkg}',
      'https://apkdone.com/?s={name_en}',
      'https://apkdone.com/?s={name}',
    ],
    notesAr: 'تحقق دائماً من تطابق التوقيع والحزمة',
    notesEn: 'Always verify original package signature',
  },
  {
    id: 'appgallery',
    name: 'Huawei AppGallery',
    domain: 'appgallery.huawei.com',
    badge: 'AG',
    taglineAr: 'متجر هواوي الرسمي',
    taglineEn: 'Official Huawei store',
    accentColor: '#60a5fa',
    urlTemplates: [
      'https://appgallery.huawei.com/search/{name_en}',
      'https://appgallery.huawei.com/search/{pkg}',
      'https://appgallery.huawei.com/search/{name}',
    ],
    notesAr: 'بديل رسمي موثوق للتطبيقات المتاحة',
    notesEn: 'Official store alternative where published',
  },
];

export const TOP_FALLBACK_SOURCE_IDS = ['apkcombo', 'apkcube', 'apkpure', 'uptodown'] as const;

function containsArabic(value: string): boolean {
  return /[\u0600-\u06FF]/.test(value);
}

/**
 * Generates ordered candidate URLs from `source.urlTemplates`, strictly putting
 * {pkg} and {name_en} ahead of any localized/Arabic {name} fallback.
 */
export function buildAlternativeSourceCandidates(
  source: AlternativeSourceConfig,
  packageId: string,
  appTitle?: string,
  appTitleEn?: string,
): string[] {
  if (source.disabled || source.urlTemplates.length === 0) {
    return [];
  }

  const cleanPkg = packageId.trim();
  const rawTitle = (appTitle || '').trim();
  const rawEn = (appTitleEn || '').trim();
  // Accept English title from explicit hl=en OR non-Arabic title
  const effectiveEn = rawEn && !containsArabic(rawEn)
    ? rawEn
    : rawTitle && !containsArabic(rawTitle)
      ? rawTitle
      : '';
  const fallbackName = rawTitle || effectiveEn || cleanPkg;

  const seen = new Set<string>();
  const nonArabicUrls: string[] = [];
  const lastResortArabicUrls: string[] = [];

  for (const tpl of source.urlTemplates) {
    if (tpl.includes('{name_en}') && !effectiveEn) {
      continue;
    }

    const usesLocalizedName = tpl.includes('{name}');
    if (usesLocalizedName && !fallbackName) {
      continue;
    }

    const built = tpl
      .replace(/\{pkg\}/g, encodeURIComponent(cleanPkg))
      .replace(/\{packageId\}/g, encodeURIComponent(cleanPkg))
      .replace(/\{name_en\}/g, encodeURIComponent(effectiveEn))
      .replace(/\{name\}/g, encodeURIComponent(fallbackName))
      .replace(/\{query\}/g, encodeURIComponent(effectiveEn || fallbackName));

    if (!/^https:\/\//i.test(built) || seen.has(built)) continue;
    seen.add(built);

    if (usesLocalizedName && containsArabic(fallbackName)) {
      lastResortArabicUrls.push(built);
    } else {
      nonArabicUrls.push(built);
    }
  }

  return [...nonArabicUrls, ...lastResortArabicUrls];
}

export function buildAlternativeSourceUrl(
  source: AlternativeSourceConfig,
  packageId: string,
  appTitle?: string,
  appTitleEn?: string,
): string {
  const candidates = buildAlternativeSourceCandidates(source, packageId, appTitle, appTitleEn);
  return candidates[0] || '';
}

export function buildGoogleSiteSearchUrl(
  source: AlternativeSourceConfig,
  packageId: string,
): string {
  const cleanPkg = packageId.trim() || 'org.mozilla.firefox';
  return `https://www.google.com/search?q=site:${encodeURIComponent(source.domain)}+${encodeURIComponent(cleanPkg)}`;
}
