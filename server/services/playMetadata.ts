import * as cheerio from 'cheerio';
import { fetch as undiciFetch } from 'undici';
import type { AppMetadata } from '../../shared/types.ts';
import { getStore } from '../utils/store.ts';
import { findLatestCacheForPackage } from '../utils/cache.ts';
import { createProxyDispatcher, resolveProxyUrlForCountry } from '../utils/validation.ts';

export class PaidAppError extends Error {
  priceText: string;
  constructor(priceText: string) {
    super(`Paid applications are not supported (${priceText}).`);
    this.name = 'PaidAppError';
    this.priceText = priceText;
  }
}

export class AppNotFoundError extends Error {
  constructor(packageId: string) {
    super(`Application "${packageId}" was not found on Google Play or F-Droid.`);
    this.name = 'AppNotFoundError';
  }
}

interface JsonLdApp {
  name?: string;
  description?: string;
  image?: string;
  operatingSystem?: string;
  applicationCategory?: string;
  author?: { name?: string };
  aggregateRating?: { ratingValue?: string | number };
  offers?: Array<{ price?: string | number; priceCurrency?: string }> | { price?: string | number; priceCurrency?: string };
}

function normalizeImageUrl(url: string): string {
  if (!url) return '';
  if (url.startsWith('//')) return `https:${url}`;
  return url;
}

function extractAfInitData(html: string): string[] {
  const blocks: string[] = [];
  const regex = /AF_initDataCallback\(([\s\S]*?)\);<\/script>/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    if (match[1]) blocks.push(match[1]);
  }
  return blocks;
}

function parseEstimatedPlaySizeBytes(fullAfText: string): number | null {
  const match = fullAfText.match(/(\d+(?:\.\d+)?)\s*(GB|MB|KB|G|M)\b/i);
  if (!match) return null;
  const num = Number(match[1]);
  const unit = match[2].toUpperCase();
  if (!Number.isFinite(num) || num <= 0) return null;
  let bytes = 0;
  if (unit === 'GB' || unit === 'G') bytes = Math.round(num * 1024 * 1024 * 1024);
  else if (unit === 'MB' || unit === 'M') bytes = Math.round(num * 1024 * 1024);
  else if (unit === 'KB') bytes = Math.round(num * 1024);
  // Sanity bounds: 50 KB to 4 GB
  if (bytes < 50 * 1024 || bytes > 4 * 1024 * 1024 * 1024) return null;
  return bytes;
}

async function fetchEnglishTitleFromPlay(
  packageId: string,
  country: string,
  dispatcher: ReturnType<typeof createProxyDispatcher>,
): Promise<string | null> {
  try {
    const url = `https://play.google.com/store/apps/details?id=${encodeURIComponent(packageId)}&hl=en&gl=${encodeURIComponent(country)}`;
    const res = await undiciFetch(url, {
      dispatcher,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const $ = cheerio.load(html);
    for (const el of $('script[type="application/ld+json"]').toArray()) {
      try {
        const parsed = JSON.parse($(el).text()) as JsonLdApp & { '@type'?: string };
        if ((parsed['@type'] === 'SoftwareApplication' || parsed.name) && parsed.name) {
          return parsed.name.trim();
        }
      } catch {
        // ignore invalid json-ld
      }
    }
    const h1 = $('h1[itemprop="name"]').first().text().trim();
    if (h1) return h1;
    const og = $('meta[property="og:title"]').attr('content')?.replace(/\s*-\s*Apps on Google Play.*$/i, '').trim();
    return og || null;
  } catch {
    return null;
  }
}

async function fetchFromGooglePlay(
  packageId: string,
  country: string,
  lang: string,
): Promise<AppMetadata | null> {
  const store = getStore();
  const proxyUrl = resolveProxyUrlForCountry(country, store.proxies);
  const dispatcher = createProxyDispatcher(proxyUrl);

  const hl = lang === 'ar' ? 'ar' : 'en';
  const url = `https://play.google.com/store/apps/details?id=${encodeURIComponent(packageId)}&hl=${hl}&gl=${encodeURIComponent(country)}`;

  const [res, enTitleResult] = await Promise.all([
    undiciFetch(url, {
      dispatcher,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': hl === 'ar' ? 'ar,en-US;q=0.9,en;q=0.8' : 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(15_000),
    }),
    hl !== 'en'
      ? fetchEnglishTitleFromPlay(packageId, country, dispatcher)
      : Promise.resolve(null),
  ]);

  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`Google Play returned HTTP ${res.status}`);
  }

  const html = await res.text();
  const $ = cheerio.load(html);

  // Parse JSON-LD structured data
  let jsonLd: JsonLdApp | null = null;
  for (const el of $('script[type="application/ld+json"]').toArray()) {
    try {
      const parsed = JSON.parse($(el).text()) as JsonLdApp & { '@type'?: string };
      if (parsed['@type'] === 'SoftwareApplication' || parsed.name) {
        jsonLd = parsed;
      }
    } catch {
      // ignore invalid JSON-LD blocks
    }
  }

  const title =
    jsonLd?.name ||
    $('h1[itemprop="name"]').first().text().trim() ||
    $('meta[property="og:title"]').attr('content')?.replace(/\s*-\s*Apps on Google Play.*$/i, '').trim() ||
    '';

  if (!title) {
    return null;
  }

  // Price & Free-Only Enforcement
  let isFree = true;
  let priceText = hl === 'ar' ? 'مجاني' : 'Free';

  const offers = jsonLd?.offers
    ? Array.isArray(jsonLd.offers)
      ? jsonLd.offers[0]
      : jsonLd.offers
    : undefined;

  if (offers && offers.price !== undefined) {
    const numericPrice = Number(offers.price);
    if (!Number.isNaN(numericPrice) && numericPrice > 0) {
      isFree = false;
      priceText = `${offers.price} ${offers.priceCurrency || ''}`.trim();
    }
  }

  // Secondary check on Play Store buy button text
  const buyButtonText = $('button[aria-label*="Buy"], meta[itemprop="price"]').attr('content') ||
    $('button[aria-label*="Buy"]').first().attr('aria-label') ||
    '';
  if (buyButtonText && !/^0(\.0+)?$/.test(buyButtonText.trim()) && /[1-9]/.test(buyButtonText)) {
    const cleaned = buyButtonText.replace(/Buy/i, '').trim();
    if (cleaned) {
      isFree = false;
      priceText = cleaned;
    }
  }

  if (!isFree) {
    throw new PaidAppError(priceText);
  }

  const developer =
    jsonLd?.author?.name ||
    $('a[href*="/store/apps/dev"]').first().text().trim() ||
    $('div.Vbfug a span').first().text().trim() ||
    'Unknown Developer';

  const icon = normalizeImageUrl(
    jsonLd?.image ||
      $('img[alt="Cover art"], img[itemprop="image"]').first().attr('src') ||
      $('meta[property="og:image"]').attr('content') ||
      '',
  );

  // Extract screenshots
  const screenshotSet = new Set<string>();
  $('img[alt="Screenshot Image"], img[data-screenshot-index], div[role="list"] img').each((_, img) => {
    const src = $(img).attr('src') || $(img).attr('data-src') || '';
    const norm = normalizeImageUrl(src);
    if (norm && norm.includes('googleusercontent.com') && !norm.includes('=s')) {
      screenshotSet.add(norm);
    } else if (norm && norm.includes('play-lh.googleusercontent.com') && screenshotSet.size < 8) {
      screenshotSet.add(norm);
    }
  });

  // Fallback screenshot extraction from AF_initDataCallback
  const afBlocks = extractAfInitData(html);
  const fullAfText = afBlocks.join('\n');

  if (screenshotSet.size === 0) {
    const imgMatches = fullAfText.match(/https:\/\/play-lh\.googleusercontent\.com\/[a-zA-Z0-9_-]{20,}/g) || [];
    for (const m of imgMatches) {
      if (m !== icon && !m.includes(icon.split('=')[0])) {
        screenshotSet.add(`${m}=w720-h1280-rw`);
      }
      if (screenshotSet.size >= 6) break;
    }
  }

  // Extract version, updatedOn, installs, androidRequired, size hints from AF blocks & DOM
  let version = 'Latest';
  const structuredVerMatch = fullAfText.match(/\[\[\["(\d+\.\d+(?:\.\d+){1,3}[^"]{0,12})"\]\]\]/);
  const semverMatch = fullAfText.match(/"(\d+\.\d+\.\d+(?:\.\d+)?)"/);
  if (structuredVerMatch?.[1]) {
    version = structuredVerMatch[1];
  } else if (semverMatch?.[1]) {
    version = semverMatch[1];
  }

  let installs = '100K+';
  const installMatch = html.match(/([0-9,.]+[KMB+]+)\s*(?:Downloads|تنزيل|عمليات تنزيل)/i);
  if (installMatch?.[1]) {
    installs = installMatch[1];
  }

  const size = '';
  const estimatedSizeBytes = parseEstimatedPlaySizeBytes(fullAfText);
  const resolvedTitleEn =
    hl === 'en'
      ? title
      : enTitleResult || (!/[\u0600-\u06FF]/.test(title) ? title : undefined);

  let androidRequired = 'Android 7.0+';
  const androidMatch = fullAfText.match(/(\d+(?:\.\d+)?)\s*(?:and up|أو أحدث)/i);
  if (androidMatch?.[1]) {
    androidRequired = `Android ${androidMatch[1]}+`;
  }

  let updatedOn = '';
  const dateMatch = fullAfText.match(/([A-Z][a-z]{2}\s+\d{1,2},\s+\d{4})/);
  if (dateMatch?.[1]) {
    updatedOn = dateMatch[1];
  }

  const ratingRaw = jsonLd?.aggregateRating?.ratingValue;
  const rating = ratingRaw ? Number(ratingRaw).toFixed(1) : '4.5';

  const category =
    jsonLd?.applicationCategory?.replace('GAME_', 'Game · ') ||
    $('a[itemprop="genre"]').first().text().trim() ||
    (hl === 'ar' ? 'تطبيق أندرويد' : 'Android App');

  const description =
    jsonLd?.description ||
    $('meta[name="description"]').attr('content') ||
    $('div[data-g-id="description"]').first().text().trim() ||
    '';

  const containsAds = /Contains ads|يتضمن إعلانات/i.test(html);
  const hasObbHint = /GAME_|OBB|expansion/i.test(`${category} ${size}`);

  const cached = findLatestCacheForPackage(packageId);

  return {
    packageId,
    title,
    titleEn: resolvedTitleEn,
    developer,
    version,
    size,
    estimatedSizeBytes,
    updatedOn: updatedOn || (hl === 'ar' ? 'حديث' : 'Recent'),
    androidRequired,
    installs,
    rating,
    category,
    description: description.slice(0, 600),
    icon,
    screenshots: Array.from(screenshotSet).slice(0, 8),
    isFree: true,
    priceText,
    containsAds,
    hasObbHint,
    metadataSource: 'google-play',
    country,
    cachedAvailable: cached
      ? {
          cacheKey: cached.cacheKey,
          filename: cached.filename,
          sizeBytes: cached.sizeBytes,
          sha256: cached.sha256,
          certSha256: cached.certSha256 ?? null,
          format: cached.format,
          providerUsed: cached.providerUsed,
          sourceUsed: cached.sourceUsed || cached.providerUsed,
          versionName: cached.versionName ?? null,
          requestedArch: cached.arch,
          actualArch: cached.actualArch || cached.arch,
          preferredFormat: cached.preferredFormat,
          isSplitArchive:
            cached.isSplitArchive ?? cached.filename.toLowerCase().endsWith('.xapk'),
          fallbackToArmv7: cached.fallbackToArmv7 ?? false,
          fileInfo: cached.fileInfo,
          expiresAt: cached.expiresAt,
        }
      : null,
  };
}

async function fetchFromFDroid(packageId: string, country: string, lang: string): Promise<AppMetadata | null> {
  try {
    const apiUrl = `https://f-droid.org/api/v1/packages/${encodeURIComponent(packageId)}`;
    const apiRes = await undiciFetch(apiUrl, { signal: AbortSignal.timeout(10_000) });
    if (!apiRes.ok) return null;

    const data = (await apiRes.json()) as {
      packageName?: string;
      suggestedVersionCode?: number;
      packages?: Array<{ versionName?: string; versionCode?: number }>;
    };

    const latest = data.packages?.[0];
    if (!latest) return null;

    // Fetch public F-Droid HTML page for human title & icon
    let title = packageId;
    let description = 'Open-source Android application hosted on F-Droid.';
    let icon = `https://f-droid.org/repo/${encodeURIComponent(packageId)}/en-US/icon_192.png`;

    try {
      const pageRes = await undiciFetch(`https://f-droid.org/packages/${encodeURIComponent(packageId)}/`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        const $ = cheerio.load(html);
        const h3 = $('h3.package-name').first().text().trim();
        const summary = $('div.package-summary').first().text().trim();
        const imgSrc = $('img.package-icon').first().attr('src');
        if (h3) title = h3;
        if (summary) description = summary;
        if (imgSrc) {
          icon = imgSrc.startsWith('http') ? imgSrc : `https://f-droid.org${imgSrc}`;
        }
      }
    } catch {
      // ignore html fallback errors
    }

    const cached = findLatestCacheForPackage(packageId);

    return {
      packageId,
      title,
      titleEn: !/[\u0600-\u06FF]/.test(title) ? title : undefined,
      developer: 'F-Droid Open Source',
      version: latest.versionName || '1.0',
      versionCode: latest.versionCode ? String(latest.versionCode) : undefined,
      size: '',
      estimatedSizeBytes: null,
      updatedOn: lang === 'ar' ? 'إصدار مفتوح المصدر' : 'FOSS Release',
      androidRequired: 'Android 6.0+',
      installs: 'FOSS',
      rating: '4.8',
      category: 'Open Source',
      description,
      icon,
      screenshots: [],
      isFree: true,
      priceText: lang === 'ar' ? 'مجاني (مفتوح المصدر)' : 'Free (Open Source)',
      containsAds: false,
      hasObbHint: false,
      metadataSource: 'f-droid',
      country,
      cachedAvailable: cached
        ? {
            cacheKey: cached.cacheKey,
            filename: cached.filename,
            sizeBytes: cached.sizeBytes,
            sha256: cached.sha256,
            certSha256: cached.certSha256 ?? null,
            format: cached.format,
            providerUsed: cached.providerUsed,
            sourceUsed: cached.sourceUsed || cached.providerUsed,
            versionName: cached.versionName ?? null,
            requestedArch: cached.arch,
            actualArch: cached.actualArch || cached.arch,
            preferredFormat: cached.preferredFormat,
            isSplitArchive:
              cached.isSplitArchive ?? cached.filename.toLowerCase().endsWith('.xapk'),
            fallbackToArmv7: cached.fallbackToArmv7 ?? false,
            fileInfo: cached.fileInfo,
            expiresAt: cached.expiresAt,
          }
        : null,
    };
  } catch {
    return null;
  }
}

export async function lookupAppMetadata(params: {
  packageId: string;
  country: string;
  lang: string;
}): Promise<AppMetadata> {
  const playMeta = await fetchFromGooglePlay(params.packageId, params.country, params.lang).catch((err) => {
    if (err instanceof PaidAppError) throw err;
    return null;
  });

  if (playMeta) return playMeta;

  const fdroidMeta = await fetchFromFDroid(params.packageId, params.country, params.lang);
  if (fdroidMeta) return fdroidMeta;

  throw new AppNotFoundError(params.packageId);
}
