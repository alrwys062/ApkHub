import gplay from 'google-play-scraper';
import type { AppSearchResultItem } from '../../shared/types.ts';

const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_SEARCH_CACHE_ENTRIES = 200;

interface SearchCacheRecord {
  expiresAt: number;
  results: AppSearchResultItem[];
}

const searchCache = new Map<string, SearchCacheRecord>();

function sweepExpiredSearchCache(): void {
  const now = Date.now();
  for (const [key, entry] of searchCache.entries()) {
    if (entry.expiresAt <= now) {
      searchCache.delete(key);
    }
  }
}

export async function searchPlayApps(params: {
  query: string;
  lang: 'ar' | 'en';
  country: string;
}): Promise<{ results: AppSearchResultItem[]; fromCache: boolean }> {
  const normalizedQuery = params.query.trim();
  const safeLang = params.lang === 'en' ? 'en' : 'ar';
  const safeCountry = params.country.trim().toLowerCase() || 'us';
  const cacheKey = `${normalizedQuery.toLowerCase()}::${safeLang}::${safeCountry}`;

  sweepExpiredSearchCache();
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { results: cached.results, fromCache: true };
  }

  const rawItems = await gplay.search({
    term: normalizedQuery,
    num: 12,
    lang: safeLang,
    country: safeCountry,
  });

  const results: AppSearchResultItem[] = (Array.isArray(rawItems) ? rawItems : [])
    .filter((item) => Boolean(item && item.appId && item.title))
    .slice(0, 12)
    .map((item) => {
      const isFree = Boolean(item.free);
      const rating =
        item.scoreText && item.scoreText.trim()
          ? item.scoreText.trim()
          : typeof item.score === 'number' && item.score > 0
            ? item.score.toFixed(1)
            : '—';

      return {
        packageId: item.appId,
        title: item.title,
        developer: item.developer || (safeLang === 'ar' ? 'مطوّر غير معروف' : 'Unknown Developer'),
        icon: item.icon || '',
        rating,
        isFree,
        priceText:
          item.priceText && item.priceText.trim()
            ? item.priceText.trim()
            : isFree
              ? safeLang === 'ar'
                ? 'مجاني'
                : 'Free'
              : safeLang === 'ar'
                ? 'مدفوع'
                : 'Paid',
      };
    });

  if (searchCache.size >= MAX_SEARCH_CACHE_ENTRIES) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey) searchCache.delete(oldestKey);
  }

  searchCache.set(cacheKey, {
    expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
    results,
  });

  return { results, fromCache: false };
}
