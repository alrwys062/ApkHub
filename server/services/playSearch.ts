import gplay from 'google-play-scraper';
import { fetch as undiciFetch } from 'undici';
import type { AppSearchResultItem } from '../../shared/types.ts';
import { appendLog } from '../utils/store.ts';

const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_SEARCH_CACHE_ENTRIES = 200;
const MAX_RESULTS = 30;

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

const GAME_HINT_REGEX =
  /\b(game|games|gaming|arcade|puzzle|racing|shooter|rpg|mmorpg|battle\s*royale|minecraft|roblox|pubg|fortnite|fifa|chess|sudoku|solitaire|casino|poker|ludo|brawl|clash|simulator|drift|zombie|sandbox|platformer|trivia|crossword|tycoon)\b|لعبة|ألعاب|العاب|قيمنق|سباق|قتال|مغامرة|ألغاز|شطرنج|لودو|игра|игры|oyun|oyunlar|游戏|ゲーム|게임/i;

function inferCategoryType(item: {
  title?: string;
  developer?: string;
  summary?: string;
  appId?: string;
}): 'app' | 'game' {
  const haystack = `${item.title || ''} ${item.summary || ''} ${item.developer || ''} ${item.appId || ''}`;
  if (GAME_HINT_REGEX.test(haystack)) {
    return 'game';
  }
  if (/games|studio|playrix|supercell|miniclip|gameloft|rovio|zynga|voodoo|king\.com/i.test(item.developer || '')) {
    return 'game';
  }
  return 'app';
}

function normalizeSearchResultItem(
  item: {
    appId?: string;
    title?: string;
    developer?: string;
    icon?: string;
    scoreText?: string;
    score?: number;
    free?: boolean;
    priceText?: string;
    summary?: string;
  },
  displayLang: 'ar' | 'en',
): AppSearchResultItem | null {
  if (!item?.appId || !item?.title) return null;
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
    developer: item.developer || (displayLang === 'ar' ? 'مطوّر غير معروف' : 'Unknown Developer'),
    icon: item.icon || '',
    rating,
    isFree,
    categoryType: inferCategoryType(item),
    priceText:
      item.priceText && item.priceText.trim()
        ? item.priceText.trim()
        : isFree
          ? displayLang === 'ar'
            ? 'مجاني'
            : 'Free'
          : displayLang === 'ar'
            ? 'مدفوع'
            : 'Paid',
  };
}

function computeTitleMatchScore(item: AppSearchResultItem, query: string): number {
  const q = query.trim().toLowerCase();
  const title = item.title.trim().toLowerCase();
  const pkg = item.packageId.trim().toLowerCase();
  const dev = item.developer.trim().toLowerCase();

  let score = 0;
  if (title === q) score += 1000;
  else if (title.startsWith(q)) score += 700;
  else if (title.includes(q)) score += 450;

  const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length > 0) {
    let matched = 0;
    for (const tok of tokens) {
      if (title.includes(tok)) matched += 1;
    }
    score += Math.round((matched / tokens.length) * 350);
  }

  if (pkg.includes(q)) score += 120;
  if (dev.includes(q)) score += 60;
  if (item.isFree) score += 20;

  const numRating = Number(item.rating);
  if (Number.isFinite(numRating) && numRating > 0) {
    score += Math.round(numRating * 3);
  }
  return score;
}

function readPath(obj: unknown, parts: Array<string | number>): unknown {
  let curr: unknown = obj;
  for (const part of parts) {
    if (curr === null || curr === undefined || typeof curr !== 'object') return undefined;
    curr = (curr as Record<string | number, unknown>)[part];
  }
  return curr;
}

/**
 * Queries Google Play Store directly WITHOUT specifying `gl` (country) parameter
 * so regional filters never hide an app on global search fallback.
 */
async function searchPlayWithoutCountry(
  term: string,
  lang: string,
): Promise<
  Array<{
    appId?: string;
    title?: string;
    developer?: string;
    icon?: string;
    scoreText?: string;
    score?: number;
    free?: boolean;
    summary?: string;
  }>
> {
  const url = `https://play.google.com/store/search?c=apps&q=${encodeURIComponent(term)}&hl=${encodeURIComponent(lang)}`;
  const res = await undiciFetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return [];

  const html = await res.text();
  const scriptRegex = />AF_initDataCallback[\s\S]*?<\/script/g;
  const keyRegex = /(ds:.*?)'/;
  const valueRegex = /data:([\s\S]*?), sideChannel: {}}\);<\//;
  const matches = html.match(scriptRegex);
  if (!matches) return [];

  const parsedData: Record<string, unknown> = {};
  for (const block of matches) {
    const k = block.match(keyRegex);
    const v = block.match(valueRegex);
    if (k?.[1] && v?.[1]) {
      try {
        parsedData[k[1]] = JSON.parse(v[1]);
      } catch {
        // ignore unparseable script block
      }
    }
  }

  const sections = readPath(parsedData, ['ds:4', 0, 1]);
  if (!Array.isArray(sections) || sections.length === 0) return [];

  const collected: Array<{
    appId?: string;
    title?: string;
    developer?: string;
    icon?: string;
    scoreText?: string;
    score?: number;
    free?: boolean;
    summary?: string;
  }> = [];

  for (const section of sections) {
    const exactCandidate = readPath(section, [23]);
    if (Array.isArray(exactCandidate)) {
      const appId = readPath(exactCandidate, [16, 3, 12, 0, 0]);
      const title = readPath(exactCandidate, [16, 2, 0, 0]);
      if (typeof appId === 'string' && typeof title === 'string') {
        const priceMicros = readPath(exactCandidate, [17, 0, 2, 0, 1, 0, 0]);
        collected.push({
          appId,
          title,
          developer: readPath(exactCandidate, [16, 2, 68, 0]) as string | undefined,
          icon: readPath(exactCandidate, [16, 2, 95, 0, 3, 2]) as string | undefined,
          summary: readPath(exactCandidate, [16, 2, 73, 0, 1]) as string | undefined,
          scoreText: readPath(exactCandidate, [16, 2, 51, 0, 0]) as string | undefined,
          score: readPath(exactCandidate, [16, 2, 51, 0, 1]) as number | undefined,
          free: priceMicros === 0 || priceMicros === undefined,
        });
      }
    }

    const appsArr = readPath(section, [22, 0]);
    if (Array.isArray(appsArr) && appsArr.length > 0) {
      for (const entry of appsArr) {
        const appId = readPath(entry, [0, 0, 0]);
        const title = readPath(entry, [0, 3]);
        if (typeof appId === 'string' && typeof title === 'string') {
          const priceMicros = readPath(entry, [0, 8, 1, 0, 0]);
          collected.push({
            appId,
            title,
            developer: readPath(entry, [0, 14]) as string | undefined,
            icon: readPath(entry, [0, 1, 3, 2]) as string | undefined,
            summary: readPath(entry, [0, 13, 1]) as string | undefined,
            scoreText: readPath(entry, [0, 4, 0]) as string | undefined,
            score: readPath(entry, [0, 4, 1]) as number | undefined,
            free: priceMicros === 0 || priceMicros === undefined,
          });
        }
      }
      break;
    }
  }

  return collected.slice(0, MAX_RESULTS);
}

function buildTypoFallbackVariants(query: string): string[] {
  const variants = new Set<string>();
  const trimmed = query.trim();

  // Strip punctuation/separators that often break strict matching
  const noPunct = trimmed.replace(/[-_.:/\\()[\]]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (noPunct && noPunct !== trimmed) variants.add(noPunct);

  // Collapse 3+ repeated letters (e.g., "whaaatsapp" -> "whatsapp")
  const collapsed = noPunct.replace(/(.)\1{2,}/giu, '$1').trim();
  if (collapsed && collapsed !== trimmed) variants.add(collapsed);

  // Collapse double letters on long words as second fuzzy guess (e.g., "whatssap" -> "whatsap")
  const deduped = noPunct.replace(/(.)\1+/giu, '$1').trim();
  if (deduped && deduped.length >= 3 && deduped !== trimmed && deduped !== collapsed) {
    variants.add(deduped);
  }

  return Array.from(variants).slice(0, 2);
}

function logSearchAttempt(params: {
  lang: string;
  country: string | null;
  query: string;
  resultsCount: number;
  note?: string;
}): void {
  const countryLabel = params.country ? params.country.toUpperCase() : 'global';
  const noteSuffix = params.note ? ` [${params.note}]` : '';
  appendLog({
    level: 'info',
    source: 'search',
    message: `Search attempt | lang=${params.lang} | country=${countryLabel} | query="${params.query}" | results=${params.resultsCount}${noteSuffix}`,
  });
}

async function runSingleGplayAttempt(params: {
  term: string;
  lang: string;
  country: string;
  displayLang: 'ar' | 'en';
}): Promise<AppSearchResultItem[]> {
  try {
    const rawItems = await gplay.search({
      term: params.term,
      num: MAX_RESULTS,
      lang: params.lang,
      country: params.country,
    });
    const normalized = (Array.isArray(rawItems) ? rawItems : [])
      .map((item) => normalizeSearchResultItem(item, params.displayLang))
      .filter((x): x is AppSearchResultItem => Boolean(x));

    logSearchAttempt({
      lang: params.lang,
      country: params.country,
      query: params.term,
      resultsCount: normalized.length,
    });
    return normalized;
  } catch (err) {
    logSearchAttempt({
      lang: params.lang,
      country: params.country,
      query: params.term,
      resultsCount: 0,
      note: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

export async function searchPlayApps(params: {
  query: string;
  lang: 'ar' | 'en';
  country: string;
}): Promise<{ results: AppSearchResultItem[]; fromCache: boolean }> {
  const normalizedQuery = params.query.trim();
  const displayLang: 'ar' | 'en' = params.lang === 'en' ? 'en' : 'ar';
  const safeCountry = params.country.trim().toLowerCase() || 'us';
  const cacheKey = `${normalizedQuery.toLowerCase()}::${displayLang}::${safeCountry}`;

  sweepExpiredSearchCache();
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { results: cached.results, fromCache: true };
  }

  // Parallel multilingual search: always search 'en' + UI lang (plus 'ar' if query contains Arabic script)
  const langsToTry = new Set<string>(['en', displayLang]);
  if (/[\u0600-\u06FF]/.test(normalizedQuery)) {
    langsToTry.add('ar');
  }

  const dedupedMap = new Map<string, AppSearchResultItem>();
  const addItems = (items: AppSearchResultItem[]) => {
    for (const item of items) {
      const key = item.packageId.toLowerCase();
      if (!dedupedMap.has(key)) {
        dedupedMap.set(key, item);
      }
    }
  };

  const primaryBatches = await Promise.all(
    Array.from(langsToTry).map((searchLang) =>
      runSingleGplayAttempt({
        term: normalizedQuery,
        lang: searchLang,
        country: safeCountry,
        displayLang,
      }),
    ),
  );
  primaryBatches.forEach(addItems);

  // Fallback 1: If 0 results, retry without specifying country (`gl` omitted)
  if (dedupedMap.size === 0) {
    const globalBatches = await Promise.all(
      Array.from(langsToTry).map(async (searchLang) => {
        try {
          const rawGlobal = await searchPlayWithoutCountry(normalizedQuery, searchLang);
          const normalized = rawGlobal
            .map((item) => normalizeSearchResultItem(item, displayLang))
            .filter((x): x is AppSearchResultItem => Boolean(x));
          logSearchAttempt({
            lang: searchLang,
            country: null,
            query: normalizedQuery,
            resultsCount: normalized.length,
            note: 'global-no-country',
          });
          return normalized;
        } catch (err) {
          logSearchAttempt({
            lang: searchLang,
            country: null,
            query: normalizedQuery,
            resultsCount: 0,
            note: `global-no-country error: ${err instanceof Error ? err.message : String(err)}`,
          });
          return [];
        }
      }),
    );
    globalBatches.forEach(addItems);
  }

  // Fallback 2: If still 0 results, try typo-tolerant query variants (both with country & without country)
  if (dedupedMap.size === 0) {
    const variants = buildTypoFallbackVariants(normalizedQuery);
    for (const variant of variants) {
      const typoBatches = await Promise.all([
        runSingleGplayAttempt({
          term: variant,
          lang: 'en',
          country: safeCountry,
          displayLang,
        }),
        searchPlayWithoutCountry(variant, 'en')
          .then((raw) => {
            const norm = raw
              .map((item) => normalizeSearchResultItem(item, displayLang))
              .filter((x): x is AppSearchResultItem => Boolean(x));
            logSearchAttempt({
              lang: 'en',
              country: null,
              query: variant,
              resultsCount: norm.length,
              note: 'typo-global-fallback',
            });
            return norm;
          })
          .catch(() => [] as AppSearchResultItem[]),
      ]);
      typoBatches.forEach(addItems);
      if (dedupedMap.size > 0) break;
    }
  }

  const results = Array.from(dedupedMap.values())
    .sort((a, b) => computeTitleMatchScore(b, normalizedQuery) - computeTitleMatchScore(a, normalizedQuery))
    .slice(0, MAX_RESULTS);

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
