import { Download, ExternalLink, Globe, HelpCircle, ShieldCheck, Smartphone } from 'lucide-react';
import { DEVICE_PROFILES, SUPPORTED_COUNTRIES } from '../../shared/deviceProfiles';
import type { Lang } from '../i18n/translations';

interface HelpAndAuroraViewProps {
  lang: Lang;
  country: string;
  setCountry: (country: string) => void;
  deviceProfileId: string;
  setDeviceProfileId: (id: string) => void;
}

export function HelpAndAuroraView({
  lang,
  country,
  setCountry,
  deviceProfileId,
  setDeviceProfileId,
}: HelpAndAuroraViewProps) {
  const isAr = lang === 'ar';

  return (
    <div className="space-y-8">
      {/* Aurora Store Clarification & Install Card */}
      <div className="apk-surface-card rounded-3xl p-6 sm:p-8">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-2xl space-y-3">
            <div className="inline-flex items-center gap-2 text-xs font-bold text-violet-300">
              <Smartphone className="h-4 w-4" />
              <span>{isAr ? 'تطبيق أندرويد رسمي مفتوح المصدر' : 'Official Open-Source Android App'}</span>
            </div>
            <h1 className="text-2xl font-extrabold text-white sm:text-3xl">
              {isAr ? 'تكامل Aurora Store والمساعدة' : 'Aurora Store & Regional Access Guide'}
            </h1>
            <p className="text-sm leading-relaxed text-slate-200">
              {isAr
                ? 'ملاحظة مهمة: Aurora Store هو تطبيق أندرويد مستقل يُثبّت على هاتفك أو جهازك اللوحي، وليس إضافة متصفح (Browser Extension). يتيح لك التصفح والتحميل من Google Play بحساب مجهول دون تسجيل دخول بحساب Google شخصي، كما يساعدك على تحميل التطبيقات المجانية غير المتاحة في بلدك.'
                : 'Important note: Aurora Store is a native Android application installed on your phone or tablet—not a desktop browser extension. It lets you browse and download free Google Play apps anonymously without a personal Google account, and spoof device/region settings for geo-restricted free apps.'}
            </p>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row lg:flex-col">
            <a
              href="https://auroraoss.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="apk-primary-btn flex items-center justify-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold text-white whitespace-nowrap"
            >
              <Download className="h-4 w-4" />
              <span>{isAr ? 'ثبّت Aurora Store (الموقع الرسمي)' : 'Install Aurora Store (AuroraOSS)'}</span>
              <ExternalLink className="h-3.5 w-3.5 opacity-80" />
            </a>
            <a
              href="https://f-droid.org/packages/com.aurora.store/"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 rounded-2xl border border-violet-400/35 bg-[#151038]/80 px-5 py-3 text-sm font-bold text-violet-100 transition-colors hover:bg-violet-600/20 whitespace-nowrap"
            >
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              <span>{isAr ? 'ثبّت عبر متجر F-Droid' : 'Install via F-Droid'}</span>
              <ExternalLink className="h-3.5 w-3.5 opacity-80" />
            </a>
          </div>
        </div>
      </div>

      {/* Step-by-step Guide + Region/Device Settings */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="apk-surface-card rounded-3xl p-6 lg:col-span-7">
          <div className="flex items-center gap-2.5">
            <HelpCircle className="h-5 w-5 text-blue-400" />
            <h2 className="text-lg font-bold text-white">
              {isAr
                ? 'كيف تستخدم Aurora Store لتحميل التطبيقات غير المتاحة في بلدك؟'
                : 'How to download geo-restricted free apps with Aurora Store'}
            </h2>
          </div>

          <ol className="mt-5 space-y-4 text-sm text-slate-200">
            <li className="rounded-2xl border border-violet-400/15 bg-[#100c2b]/70 p-4">
              <div className="font-bold text-white">
                {isAr ? '01. تثبيت التطبيق على أندرويد' : '01. Install Aurora Store on Android'}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-300">
                {isAr
                  ? 'حمّل تطبيق Aurora Store من الموقع الرسمي auroraoss.com أو من F-Droid وثبّته على هاتفك الأندرويد.'
                  : 'Download the Aurora Store APK from auroraoss.com or F-Droid and install it on your Android device.'}
              </p>
            </li>
            <li className="rounded-2xl border border-violet-400/15 bg-[#100c2b]/70 p-4">
              <div className="font-bold text-white">
                {isAr ? '02. اختر تسجيل الدخول المجهول (Anonymous)' : '02. Choose Anonymous Login'}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-300">
                {isAr
                  ? 'عند فتح التطبيق، اختر "مجهول" (Anonymous) ليحصل التطبيق تلقائياً على رمز جلسة مؤقت من خادم Aurora Dispenser.'
                  : 'On first launch, select "Anonymous" so Aurora fetches an anonymous session token via its dispenser.'}
              </p>
            </li>
            <li className="rounded-2xl border border-violet-400/15 bg-[#100c2b]/70 p-4">
              <div className="font-bold text-white">
                {isAr ? '03. غيّر الدولة أو الجهاز عبر Spoof Manager' : '03. Switch Region/Device via Spoof Manager'}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-300">
                {isAr
                  ? 'من القائمة الجانبية في Aurora Store افتح Spoof Manager واختر ملف جهاز أو لغة/دولة أخرى (مثل الولايات المتحدة أو ألمانيا)، ثم ارجع واضغط زر "افتح في Aurora Store" هنا.'
                  : 'Open Spoof Manager inside Aurora Store to pick a different region/locale or device profile, then tap "Open in Aurora Store" from APK Hub.'}
              </p>
            </li>
          </ol>
        </div>

        {/* Regional & Device Settings Panel */}
        <div className="apk-surface-card rounded-3xl p-6 lg:col-span-5">
          <div className="flex items-center gap-2.5">
            <Globe className="h-5 w-5 text-violet-400" />
            <h2 className="text-lg font-bold text-white">
              {isAr ? 'إعدادات الدولة والجهاز لخادم APK Hub' : 'Backend Region & Device Settings'}
            </h2>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-300">
            {isAr
              ? 'تُرسل هذه الإعدادات مع طلبات الفحص والتحميل إلى الخادم لاختيار المتجر الإقليمي والبروكسي المناسب للدولة (إن وُجد).'
              : 'Sent with lookup and download requests to select the regional storefront and matching country proxy when configured.'}
          </p>

          <div className="mt-5 space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                {isAr ? 'الدولة المستهدفة (Country / Region)' : 'Target Country (gl)'}
              </label>
              <select
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="w-full rounded-xl border border-violet-400/25 bg-[#120d30] px-3.5 py-2.5 text-sm text-white outline-none focus:border-blue-400"
              >
                {SUPPORTED_COUNTRIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {isAr ? c.nameAr : c.nameEn}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                {isAr ? 'ملف الجهاز (Device Profile)' : 'Device Profile (Spoof)'}
              </label>
              <select
                value={deviceProfileId}
                onChange={(e) => setDeviceProfileId(e.target.value)}
                className="w-full rounded-xl border border-violet-400/25 bg-[#120d30] px-3.5 py-2.5 text-sm text-white outline-none focus:border-blue-400"
              >
                {DEVICE_PROFILES.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="rounded-2xl border border-violet-400/15 bg-[#100c2b]/70 p-3.5 text-xs text-slate-300">
              {isAr
                ? 'تم تفعيل الإعدادات تلقائياً لجميع عمليات البحث والتحميل في هذه الجلسة.'
                : 'Settings apply immediately to all lookup and download requests in your current session.'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
