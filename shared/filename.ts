import type { PackageFormat } from './types.ts';

const UNSAFE_WIN_CHARS = /[\\/:*?"<>|\x00-\x1f]/g;
const DISALLOWED_NAME_CHARS = /[^\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFFa-zA-Z0-9_]/g;

/**
 * Cleans Google Play displayed app title for safe cross-platform download filenames:
 * - Replaces whitespace runs with `_`
 * - Strips unsafe path/OS characters `/ \ : * ? " < > |` and punctuation
 * - Preserves Arabic letters, English letters, digits, and `_`
 * - Truncates cleanly to max 40 characters
 */
export function sanitizeAppNameForFilename(appTitle: string, packageIdFallback?: string): string {
  const raw = String(appTitle || '').trim();
  const replacedSpaces = raw.replace(/\s+/g, '_').replace(UNSAFE_WIN_CHARS, '');
  let cleaned = replacedSpaces
    .replace(DISALLOWED_NAME_CHARS, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (cleaned.length > 40) {
    cleaned = cleaned.slice(0, 40).replace(/_+$/g, '');
  }

  if (!cleaned && packageIdFallback) {
    const tail = packageIdFallback.split('.').pop() || packageIdFallback;
    cleaned = tail
      .replace(/[^a-zA-Z0-9_]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
  }

  return cleaned || 'APKHub_App';
}

/**
 * Sanitizes versionName for `_vVERSION` segment.
 * Returns empty string if version is unavailable, "unknown", or "latest".
 */
export function sanitizeVersionForFilename(versionName?: string | null): string {
  if (!versionName) return '';
  const trimmed = String(versionName).trim().replace(/^[vV]+(?=\d)/, '');
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (
    lower === 'unknown' ||
    lower === 'latest' ||
    lower === 'null' ||
    lower === 'undefined' ||
    lower === 'n/a' ||
    lower.includes('varies')
  ) {
    return '';
  }

  const cleaned = trimmed.replace(/[^a-zA-Z0-9._-]/g, '').replace(/^\.+|\.+$/g, '').slice(0, 24);
  if (!cleaned || !/\d/.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Builds `اسم_التطبيق_vالإصدار_APKHub.امتداد` (omitting `_vالإصدار` when version is unavailable).
 */
export function buildDownloadFilename(params: {
  appTitle: string;
  packageId?: string;
  versionName?: string | null;
  extension: PackageFormat | 'apk' | 'xapk';
}): string {
  const safeName = sanitizeAppNameForFilename(params.appTitle, params.packageId);
  const safeVersion = sanitizeVersionForFilename(params.versionName);
  const ext = params.extension === 'xapk' ? 'xapk' : 'apk';

  if (safeVersion) {
    return `${safeName}_v${safeVersion}_APKHub.${ext}`;
  }
  return `${safeName}_APKHub.${ext}`;
}
