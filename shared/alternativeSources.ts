export interface AlternativeSourceConfig {
  id: string;
  name: string;
  badge: string;
  taglineAr: string;
  taglineEn: string;
  accentColor: string;
  urlTemplate: string;
  notesAr: string;
  notesEn: string;
}

/**
 * Editable configuration for Alternative APK Sources.
 * Placeholders:
 * - {query} is replaced with the Google Play app title (or package ID if title unavailable)
 * - {packageId} is replaced with the Android package name
 */
export const ALTERNATIVE_SOURCES: AlternativeSourceConfig[] = [
  {
    id: 'apkcombo',
    name: 'APKCombo',
    badge: 'AC',
    taglineAr: 'تحميل APK و XAPK سريع',
    taglineEn: 'Fast APK & XAPK mirror',
    accentColor: '#7c3aed',
    urlTemplate: 'https://apkcombo.com/search/{query}',
    notesAr: 'يدعم اختيار المعمارية وإصدار أندرويد',
    notesEn: 'Supports architecture & Android version selection',
  },
  {
    id: 'apkcube',
    name: 'APKCube',
    badge: 'CB',
    taglineAr: 'أرشيف APK و XAPK موثق التوقيع',
    taglineEn: 'Signature-verified APK & XAPK mirror',
    accentColor: '#4f46e5',
    urlTemplate: 'https://apkcube.com/search?q={query}',
    notesAr: 'تطبيقات وألعاب أندرويد مجانية بتحقق التوقيع',
    notesEn: 'Free Android APK & XAPK catalog with signature checks',
  },
  {
    id: 'apkpure',
    name: 'APKPure',
    badge: 'AP',
    taglineAr: 'أرشيف موثوق للتطبيقات',
    taglineEn: 'Trusted APK/XAPK archive',
    accentColor: '#2563eb',
    urlTemplate: 'https://apkpure.com/search?q={query}',
    notesAr: 'إصدارات قديمة وجديدة بتوقيع أصلي',
    notesEn: 'Historical and latest signed builds',
  },
  {
    id: 'uptodown',
    name: 'Uptodown',
    badge: 'UP',
    taglineAr: 'متجر عالمي متعدد اللغات',
    taglineEn: 'Multi-region app directory',
    accentColor: '#3b82f6',
    urlTemplate: 'https://en.uptodown.com/android/search?q={query}',
    notesAr: 'يعمل بدون قيود جغرافية لمعظم الدول',
    notesEn: 'Region-free access for most free apps',
  },
  {
    id: 'apkmirror',
    name: 'APKMirror',
    badge: 'AM',
    taglineAr: 'توقيعات متحقق منها',
    taglineEn: 'Cryptographically verified',
    accentColor: '#8b5cf6',
    urlTemplate: 'https://www.apkmirror.com/?post_type=app_release&searchtype=apk&s={query}',
    notesAr: 'فحص يدوي لتوقيع المطور الرسمي',
    notesEn: 'Manually verified developer signatures',
  },
  {
    id: 'aptoide',
    name: 'Aptoide',
    badge: 'AT',
    taglineAr: 'مستودعات مجتمعية مفتوحة',
    taglineEn: 'Community repositories',
    accentColor: '#6366f1',
    urlTemplate: 'https://en.aptoide.com/search?query={query}',
    notesAr: 'تحقق من علامة Trusted قبل التثبيت',
    notesEn: 'Check the Trusted badge before installing',
  },
  {
    id: 'fdroid',
    name: 'F-Droid',
    badge: 'FD',
    taglineAr: 'تطبيقات حرة ومفتوحة المصدر',
    taglineEn: 'Free & Open Source (FOSS)',
    accentColor: '#60a5fa',
    urlTemplate: 'https://search.f-droid.org/?q={query}',
    notesAr: 'مبني من الشيفرة المصدرية بدون تتبع',
    notesEn: 'Reproducible builds from source code',
  },
  {
    id: 'apkmonk',
    name: 'APKMonk',
    badge: 'MK',
    taglineAr: 'روابط APK و OBB للألعاب',
    taglineEn: 'APK & game OBB archive',
    accentColor: '#7c3aed',
    urlTemplate: 'https://www.apkmonk.com/search?q={query}',
    notesAr: 'مفيد للألعاب الكبيرة مع ملفات OBB',
    notesEn: 'Helpful for games with OBB expansion files',
  },
  {
    id: 'apkfab',
    name: 'APKFab',
    badge: 'AF',
    taglineAr: 'نسخ محدثة مباشرة',
    taglineEn: 'Direct clean builds',
    accentColor: '#2563eb',
    urlTemplate: 'https://apkfab.com/search?q={query}',
    notesAr: 'بحث سريع بالاسم أو معرف الحزمة',
    notesEn: 'Fast lookup by app name or package ID',
  },
  {
    id: 'evozi',
    name: 'Evozi',
    badge: 'EV',
    taglineAr: 'مولّد روابط Google Play',
    taglineEn: 'Play Store APK generator',
    accentColor: '#8b5cf6',
    urlTemplate: 'https://apps.evozi.com/apk-downloader/?id={packageId}',
    notesAr: 'توليد رابط مباشر من خوادم Google Play',
    notesEn: 'On-demand direct Play link generator',
  },
  {
    id: 'apksupport',
    name: 'APKSupport',
    badge: 'AS',
    taglineAr: 'تنزيل مخصص للمعمارية',
    taglineEn: 'Custom ABI & DPI fetcher',
    accentColor: '#3b82f6',
    urlTemplate: 'https://apk.support/search?q={query}',
    notesAr: 'خيارات دقيقة للـ ABI وإصدار النظام',
    notesEn: 'Granular ABI and SDK target options',
  },
  {
    id: 'apkdone',
    name: 'APKdone',
    badge: 'AD',
    taglineAr: 'دليل تطبيقات وألعاب مجانية',
    taglineEn: 'Apps & games catalog',
    accentColor: '#6366f1',
    urlTemplate: 'https://apkdone.com/?s={query}',
    notesAr: 'تحقق دائماً من تطابق التوقيع والحزمة',
    notesEn: 'Always verify original package signature',
  },
  {
    id: 'appgallery',
    name: 'Huawei AppGallery',
    badge: 'AG',
    taglineAr: 'متجر هواوي الرسمي',
    taglineEn: 'Official Huawei store',
    accentColor: '#60a5fa',
    urlTemplate: 'https://appgallery.huawei.com/search/{query}',
    notesAr: 'بديل رسمي موثوق للتطبيقات المتاحة',
    notesEn: 'Official store alternative where published',
  },
];

export const TOP_FALLBACK_SOURCE_IDS = ['apkcombo', 'apkcube', 'apkpure', 'uptodown'] as const;

export function buildAlternativeSourceUrl(
  source: AlternativeSourceConfig,
  packageId: string,
  appTitle?: string,
): string {
  const cleanPkg = packageId.trim();
  const cleanQuery = (appTitle && appTitle.trim()) || cleanPkg;
  return source.urlTemplate
    .replace('{query}', encodeURIComponent(cleanQuery))
    .replace('{packageId}', encodeURIComponent(cleanPkg));
}
