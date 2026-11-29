export interface AlternativeSourceConfig {
  id: string;
  name: string;
  taglineAr: string;
  taglineEn: string;
  accentColor: string;
  urlTemplate: string;
  notesAr: string;
  notesEn: string;
}

/**
 * Editable configuration for the 12 Alternative APK Sources.
 * Placeholders: {packageId} is automatically replaced with the validated Android package name.
 * No scraping is performed—links open the target app page directly in a new tab.
 */
export const ALTERNATIVE_SOURCES: AlternativeSourceConfig[] = [
  {
    id: 'apkcombo',
    name: 'APKCombo',
    taglineAr: 'تحميل APK و XAPK سريع',
    taglineEn: 'Fast APK & XAPK mirror',
    accentColor: '#7c3aed',
    urlTemplate: 'https://apkcombo.com/app/{packageId}/',
    notesAr: 'يدعم اختيار المعمارية وإصدار أندرويد',
    notesEn: 'Supports architecture & Android version selection',
  },
  {
    id: 'apkpure',
    name: 'APKPure',
    taglineAr: 'أرشيف موثوق للتطبيقات',
    taglineEn: 'Trusted APK/XAPK archive',
    accentColor: '#2563eb',
    urlTemplate: 'https://apkpure.com/app/{packageId}',
    notesAr: 'إصدارات قديمة وجديدة بتوقيع أصلي',
    notesEn: 'Historical and latest signed builds',
  },
  {
    id: 'apkmirror',
    name: 'APKMirror',
    taglineAr: 'توقيعات متحقق منها',
    taglineEn: 'Cryptographically verified',
    accentColor: '#8b5cf6',
    urlTemplate: 'https://www.apkmirror.com/?post_type=app_release&searchtype=apk&s={packageId}',
    notesAr: 'فحص يدوي لتوقيع المطور الرسمي',
    notesEn: 'Manually verified developer signatures',
  },
  {
    id: 'uptodown',
    name: 'Uptodown',
    taglineAr: 'متجر عالمي متعدد اللغات',
    taglineEn: 'Multi-region app directory',
    accentColor: '#3b82f6',
    urlTemplate: 'https://en.uptodown.com/android/search/{packageId}',
    notesAr: 'يعمل بدون قيود جغرافية لمعظم الدول',
    notesEn: 'Region-free access for most free apps',
  },
  {
    id: 'aptoide',
    name: 'Aptoide',
    taglineAr: 'مستودعات مجتمعية مفتوحة',
    taglineEn: 'Community repositories',
    accentColor: '#6366f1',
    urlTemplate: 'https://en.aptoide.com/search?query={packageId}',
    notesAr: 'تحقق من علامة Trusted قبل التثبيت',
    notesEn: 'Check the Trusted badge before installing',
  },
  {
    id: 'fdroid',
    name: 'F-Droid',
    taglineAr: 'تطبيقات حرة ومفتوحة المصدر',
    taglineEn: 'Free & Open Source (FOSS)',
    accentColor: '#60a5fa',
    urlTemplate: 'https://f-droid.org/packages/{packageId}/',
    notesAr: 'مبني من الشيفرة المصدرية بدون تتبع',
    notesEn: 'Reproducible builds from source code',
  },
  {
    id: 'apkmonk',
    name: 'APKMonk',
    taglineAr: 'روابط APK و OBB للألعاب',
    taglineEn: 'APK & game OBB archive',
    accentColor: '#7c3aed',
    urlTemplate: 'https://www.apkmonk.com/app/{packageId}/',
    notesAr: 'مفيد للألعاب الكبيرة مع ملفات OBB',
    notesEn: 'Helpful for games with OBB expansion files',
  },
  {
    id: 'apkfab',
    name: 'APKFab',
    taglineAr: 'نسخ محدثة مباشرة',
    taglineEn: 'Direct clean builds',
    accentColor: '#2563eb',
    urlTemplate: 'https://apkfab.com/search?q={packageId}',
    notesAr: 'بحث سريع بالاسم أو معرف الحزمة',
    notesEn: 'Fast lookup by app name or package ID',
  },
  {
    id: 'evozi',
    name: 'Evozi',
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
    taglineAr: 'تنزيل مخصص للمعمارية',
    taglineEn: 'Custom ABI & DPI fetcher',
    accentColor: '#3b82f6',
    urlTemplate: 'https://apk.support/app/{packageId}',
    notesAr: 'خيارات دقيقة للـ ABI وإصدار النظام',
    notesEn: 'Granular ABI and SDK target options',
  },
  {
    id: 'apkdone',
    name: 'APKdone',
    taglineAr: 'دليل تطبيقات وألعاب مجانية',
    taglineEn: 'Apps & games catalog',
    accentColor: '#6366f1',
    urlTemplate: 'https://apkdone.com/?s={packageId}',
    notesAr: 'تحقق دائماً من تطابق التوقيع والحزمة',
    notesEn: 'Always verify original package signature',
  },
  {
    id: 'appgallery',
    name: 'Huawei AppGallery',
    taglineAr: 'متجر هواوي الرسمي',
    taglineEn: 'Official Huawei store',
    accentColor: '#60a5fa',
    urlTemplate: 'https://appgallery.huawei.com/search/{packageId}',
    notesAr: 'بديل رسمي موثوق للتطبيقات المتاحة',
    notesEn: 'Official store alternative where published',
  },
];

export function buildAlternativeSourceUrl(source: AlternativeSourceConfig, packageId: string): string {
  const safePkg = encodeURIComponent(packageId.trim());
  return source.urlTemplate.replace('{packageId}', safePkg);
}
