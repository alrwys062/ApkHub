import { useState } from 'react';
import type { FormEvent } from 'react';
import { CheckCircle2, Flag, X } from 'lucide-react';
import type { Lang } from '../i18n/translations';

interface ReportModalProps {
  lang: Lang;
  initialPackageId: string;
  onClose: () => void;
}

export function ReportModal({ lang, initialPackageId, onClose }: ReportModalProps) {
  const [packageId, setPackageId] = useState(initialPackageId);
  const [type, setType] = useState<'dmca' | 'malware' | 'paid' | 'other'>('dmca');
  const [email, setEmail] = useState('');
  const [details, setDetails] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packageId, type, email, details }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error || 'Failed to submit report.');
      } else {
        setSubmitted(true);
      }
    } catch {
      setError('Network error while submitting report.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="apk-surface-card w-full max-w-lg rounded-3xl p-6">
        <div className="flex items-center justify-between border-b border-violet-400/15 pb-4">
          <div className="flex items-center gap-2.5">
            <Flag className="h-5 w-5 text-rose-400" />
            <h3 className="text-lg font-bold text-white">
              {lang === 'ar' ? 'إبلاغ عن تطبيق أو طلب إزالة DMCA' : 'Report Package or DMCA Takedown'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-violet-500/20 hover:text-white"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {submitted ? (
          <div className="py-8 text-center">
            <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-400" />
            <h4 className="mt-3 text-base font-bold text-white">
              {lang === 'ar' ? 'تم استلام البلاغ بنجاح' : 'Report Submitted Successfully'}
            </h4>
            <p className="mt-1 text-sm text-slate-300">
              {lang === 'ar'
                ? 'سيتم مراجعة الحزمة من قبل الإدارة وحظرها فوراً عند مخالفة السياسات.'
                : 'Our administrators will review the package and add it to the blocklist if warranted.'}
            </p>
            <button
              type="button"
              onClick={onClose}
              className="apk-primary-btn mt-5 rounded-xl px-5 py-2.5 text-sm font-bold text-white"
            >
              {lang === 'ar' ? 'إغلاق' : 'Close'}
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-300">
                {lang === 'ar' ? 'معرّف الحزمة (Package ID)' : 'Package ID'}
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

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  {lang === 'ar' ? 'نوع البلاغ' : 'Report Type'}
                </label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value as 'dmca' | 'malware' | 'paid' | 'other')}
                  className="w-full rounded-xl border border-violet-400/25 bg-[#120d30] px-3 py-2.5 text-sm text-white outline-none focus:border-blue-400"
                >
                  <option value="dmca">{lang === 'ar' ? 'حقوق ملكية (DMCA)' : 'DMCA Takedown'}</option>
                  <option value="paid">{lang === 'ar' ? 'تطبيق مدفوع' : 'Paid App Violation'}</option>
                  <option value="malware">{lang === 'ar' ? 'محتوى ضار / مشبوه' : 'Malware / Abuse'}</option>
                  <option value="other">{lang === 'ar' ? 'أخرى' : 'Other'}</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  {lang === 'ar' ? 'البريد الإلكتروني (اختياري)' : 'Contact Email (Optional)'}
                </label>
                <input
                  type="email"
                  dir="ltr"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="legal@example.com"
                  className="w-full rounded-xl border border-violet-400/25 bg-[#120d30] px-3.5 py-2.5 text-sm text-white outline-none focus:border-blue-400"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-300">
                {lang === 'ar' ? 'التفاصيل' : 'Details'}
              </label>
              <textarea
                required
                rows={3}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                placeholder={
                  lang === 'ar'
                    ? 'اكتب سبب البلاغ أو رابط إثبات الملكية...'
                    : 'Describe the issue or provide copyright ownership details...'
                }
                className="w-full rounded-xl border border-violet-400/25 bg-[#120d30] px-3.5 py-2.5 text-sm text-white outline-none focus:border-blue-400"
              />
            </div>

            {error && <p className="text-xs font-medium text-rose-300">{error}</p>}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-violet-400/25 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-violet-500/15"
              >
                {lang === 'ar' ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="apk-primary-btn rounded-xl px-5 py-2 text-xs font-bold text-white disabled:opacity-60"
              >
                {submitting
                  ? lang === 'ar'
                    ? 'جاري الإرسال...'
                    : 'Submitting...'
                  : lang === 'ar'
                    ? 'إرسال البلاغ'
                    : 'Submit Report'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
