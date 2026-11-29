const PACKAGE_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;

export type SearchInputClassification =
  | { kind: 'empty' }
  | { kind: 'package'; packageId: string }
  | { kind: 'invalid-url' }
  | { kind: 'name'; query: string };

export function extractPackageIdClient(raw: string): {
  valid: boolean;
  packageId: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: false, packageId: '' };

  let candidate = trimmed;
  if (trimmed.includes('://') || trimmed.includes('play.google.com') || trimmed.includes('id=')) {
    try {
      const normalized = trimmed.startsWith('play.google.com') ? `https://${trimmed}` : trimmed;
      const parsed = new URL(normalized);
      const id = parsed.searchParams.get('id');
      if (id) candidate = id.trim();
    } catch {
      const match = trimmed.match(/[?&]id=([a-zA-Z0-9_.]+)/);
      if (match?.[1]) candidate = match[1];
    }
  }

  return {
    valid: candidate.length <= 150 && PACKAGE_REGEX.test(candidate),
    packageId: candidate,
  };
}

export function classifySearchInput(raw: string): SearchInputClassification {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: 'empty' };

  const looksLikeUrl =
    trimmed.includes('://') ||
    trimmed.toLowerCase().includes('play.google.com') ||
    /[?&]id=/.test(trimmed) ||
    trimmed.startsWith('market://');

  const pkgCheck = extractPackageIdClient(trimmed);
  if (pkgCheck.valid) {
    return { kind: 'package', packageId: pkgCheck.packageId };
  }

  if (looksLikeUrl) {
    return { kind: 'invalid-url' };
  }

  return { kind: 'name', query: trimmed };
}

export function buildAuroraMarketUrl(packageId: string): string {
  return `market://details?id=${encodeURIComponent(packageId)}`;
}

export function buildAuroraAndroidIntentUrl(packageId: string): string {
  const encoded = encodeURIComponent(packageId);
  return `intent://details?id=${encoded}#Intent;scheme=market;package=com.aurora.store;S.browser_fallback_url=${encodeURIComponent(`https://play.google.com/store/apps/details?id=${encoded}`)};end`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}
