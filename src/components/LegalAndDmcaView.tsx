import { useState } from 'react';
import type { FormEvent } from 'react';
import { CheckCircle2, FileText, ShieldAlert } from 'lucide-react';
import type { Lang } from '../i18n/translations';

interface LegalAndDmcaViewProps {
  lang: Lang;
}

export function LegalAndDmcaView({ lang }: LegalAndDmcaViewProps) {
  const isAr = lang === 'ar';
  const [packageId, setPackageId] = useState('');
  const [email, setEmail] = useState('');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submitDmca = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packageId, type: 'dmca', email, details }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error || 'Submission failed.');
      } else {
        setDone(true);
        setPackageId('');
        setDetails('');
      }
    } catch {
      setError('Network error while submitting DMCA request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Terms of Use & Free-Only Policy */}
      <div className="apk-surface-card space-y-5 rounded-3xl p-6 sm:p-8 lg:col-span-7">
        <div className="flex items-center gap-2.5">
          <FileText className="h-5 w-5 text-blue-400" />
          <h1 className="text-2xl font-extrabold text-white">
            {isAr ? 'شروط الاستخدام وسياسة DMCA' : 'Terms of Use & DMCA Policy'}
          </h1>
        </div>

        <div className="space-y-4 text-sm leading-relaxed text-slate-200">
          <div>
            <h2 className="font-bold text-white">
              {isAr ? '1. التطبيقات المجانية فقط' : '1. Free Applications Only'}
            </h2>
            <p className="mt-1 text-slate-300">
              {isAr
                ? 'يدعم موقع APK Hub التطبيقات والألعاب المجانية بالكامل فقط. يتم فحص كل طلب تلقائياً على الخادم ورفض أي تطبيق مدفوع، ولا يوفر الموقع أي وسيلة لتجاوز الدفع أو التراخيص.'
                : 'APK Hub strictly supports free-of-charge Android applications and games only. Every lookup and download request verifies pricing server-side and rejects paid apps with no bypass mechanisms.'}
            </p>
          </div>

          <div>
            <h2 className="font-bold text-white">
              {isAr ? '2. المصادر العامة وإخلاء المسؤولية' : '2. Public Sources & User Responsibility'}
            </h2>
            <p className="mt-1 text-slate-300">
              {isAr
                ? 'الملفات والبيانات المعروضة مصدرها مستودعات ومرايا عامة. يوفر الموقع بصمة SHA256 للتحقق من سلامة الملف، ويظل المستخدم مسؤولاً بالكامل عن التحقق من التوافق والاستخدام وفق القوانين المحلية.'
                : 'All metadata and packages originate from public repositories and mirrors. APK Hub provides SHA256 checksums for file integrity verification, and users remain solely responsible for lawful usage.'}
            </p>
          </div>

          <div>
            <h2 className="font-bold text-white">
              {isAr ? '3. التخزين المؤقت (24 ساعة)' : '3. 24-Hour Ephemeral Cache'}
            </h2>
            <p className="mt-1 text-slate-300">
              {isAr
                ? 'يتم حذف الملفات المخزنة مؤقتاً تلقائياً بعد 24 ساعة. في حال وجود طلب إزالة DMCA، يتم حظر الحزمة فوراً ومنع إعادة تخزينها.'
                : 'Cached artifacts automatically expire and purge after 24 hours. Packages subject to a verified DMCA notice are permanently blocked.'}
            </p>
          </div>
        </div>
      </div>

      {/* DMCA Takedown Request Form */}
      <div className="apk-surface-card rounded-3xl p-6 sm:p-8 lg:col-span-5">
        <div className="flex items-center gap-2.5">
          <ShieldAlert className="h-5 w-5 text-rose-400" />
          <h2 className="text-lg font-bold text-white">
            {isAr ? 'نموذج طلب إزالة (DMCA Takedown)' : 'Submit DMCA Takedown Notice'}
          </h2>
        </div>

        {done ? (
          <div className="mt-6 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5 text-center">
            <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-400" />
            <p className="mt-3 text-sm font-bold text-white">
              {isAr ? 'تم استلام طلب الإزالة بنجاح' : 'DMCA Notice Received'}
            </p>
            <button
              type="button"
              onClick={() => setDone(false)}
              className="mt-4 text-xs font-semibold text-blue-300 underline"
            >
              {isAr ? 'إرسال طلب آخر' : 'Submit another notice'}
            </button>
          </div>
        ) : (
          <form onSubmit={submitDmca} className="mt-5 space-y-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-300">
                {isAr ? 'معرّف الحزمة (Package ID)' : 'Target Package ID'}
              </label>
              <input
                type="text"
                required
                dir="ltr"
                value={packageId}
                onChange={(e) => setPackageId(e.target.value)}
                placeholder="com.example.app"
                className="w-full rounded-xl border border-violet-400/25 bg-[#120d30] px-3.5 py-2.5 font-mono text-sm text-white outline-none focus:border-blue-400"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-300">
                {isAr ? 'البريد الإلكتروني الرسمي' : 'Authorized Contact Email'}
              </label>
              <input
                type="email"
                required
                dir="ltr"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="copyright@company.com"
                className="w-full rounded-xl border border-violet-400/25 bg-[#120d30] px-3.5 py-2.5 text-sm text-white outline-none focus:border-blue-400"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-300">
                {isAr ? 'إثبات الملكية وسبب الإزالة' : 'Ownership Proof & Details'}
              </label>
              <textarea
                required
                rows={4}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                className="w-full rounded-xl border border-violet-400/25 bg-[#120d30] px-3.5 py-2.5 text-sm text-white outline-none focus:border-blue-400"
              />
            </div>

            {error && <p className="text-xs text-rose-300">{error}</p>}

            <button
              type="submit"
              disabled={submitting}
              className="apk-primary-btn w-full rounded-2xl py-3 text-sm font-bold text-white disabled:opacity-60"
            >
              {submitting
                ? isAr
                  ? 'جاري الإرسال...'
                  : 'Submitting...'
                : isAr
                  ? 'إرسال طلب الإزالة'
                  : 'Submit Takedown Request'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
