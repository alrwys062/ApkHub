import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { fetch as undiciFetch } from 'undici';
import {
  ALTERNATIVE_SOURCES,
  buildAlternativeSourceCandidates,
  buildAlternativeSourceUrl,
} from '../../shared/alternativeSources.ts';
import { ANDROID_VERSIONS, DEVICE_PROFILES, SUPPORTED_COUNTRIES } from '../../shared/deviceProfiles.ts';
import {
  appendBrokenSourceReport,
  appendLog,
  clearBrokenSourceReports,
  getBrokenSourceSummary,
  getStore,
  hashPassword,
  isAdminConfigured,
  revokeAdminToken,
  saveStore,
  signAdminToken,
  verifyAdminCredential,
  verifyAdminToken,
} from '../utils/store.ts';
import {
  cleanupExpiredCache,
  findValidCacheEntry,
  getCacheEntryByKey,
  listCacheEntries,
} from '../utils/cache.ts';
import { buildContentDisposition } from '../utils/bundler.ts';
import { getProvidersAvailability } from '../providers/registry.ts';
import { hasGooglePlayCredentials } from '../providers/googlePlayApkeepProvider.ts';
import { AppNotFoundError, lookupAppMetadata, PaidAppError } from '../services/playMetadata.ts';
import { searchPlayApps } from '../services/playSearch.ts';
import { getLastRejectedFile } from '../utils/rejectedFile.ts';
import {
  buildInsufficientDiskJobEvent,
  cancelDownloadJob,
  checkDiskSpaceForDownload,
  getJobRecord,
  startDownloadJob,
} from '../services/downloadManager.ts';
import {
  createRateLimiter,
  extractAndValidatePackageId,
  getClientIp,
  sanitizeAndroidApi,
  sanitizeArch,
  sanitizeCountry,
  sanitizeDeviceProfileId,
  sanitizeSearchQuery,
  validateProxyUrl,
  verifyTurnstileToken,
} from '../utils/validation.ts';

interface SourceVerifyCacheRecord {
  expiresAt: number;
  results: Array<{ id: string; url: string; ok: boolean; status: number; disabled?: boolean }>;
}

const sourceVerifyCache = new Map<string, SourceVerifyCacheRecord>();
const SOURCE_VERIFY_TTL_MS = 10 * 60 * 1000;

async function verifySingleAlternativeUrl(
  url: string,
): Promise<{ ok: boolean; status: number }> {
  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  };

  try {
    let res = await undiciFetch(url, {
      method: 'HEAD',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(4500),
    });

    if (res.status === 405 || res.status === 501) {
      res = await undiciFetch(url, {
        method: 'GET',
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(4500),
      });
    }

    // 2xx/3xx = open; 403/429/503 = Cloudflare/WAF interactive browser protection;
    // Uptodown Varnish shields datacenter IPs with 404/410 + x-edge-control-remove header
    const isUptodownEdgeShield =
      url.includes('uptodown.com') &&
      (res.status === 410 ||
        (res.status === 404 && Boolean(res.headers.get('x-edge-control-remove'))));

    const isWorking =
      (res.status >= 200 && res.status < 400) ||
      res.status === 403 ||
      res.status === 429 ||
      res.status === 503 ||
      isUptodownEdgeShield;

    return { ok: isWorking, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  const lookupLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 30,
    message: 'Too many lookup requests from this IP. Please wait a minute.',
  });

  const downloadLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 12,
    message: 'Download rate limit exceeded for this IP. Please try again shortly.',
  });

  const authLimiter = createRateLimiter({
    windowMs: 15 * 60_000,
    max: 20,
    message: 'Too many authentication attempts. Please wait 15 minutes.',
  });

  const reportLimiter = createRateLimiter({
    windowMs: 60 * 60_000,
    max: 15,
    message: 'Report submission limit reached. Please try again later.',
  });

  function requireAdmin(req: Request, res: Response, next: NextFunction): void {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token || !verifyAdminToken(token)) {
      res.status(401).json({ error: 'Unauthorized admin session.' });
      return;
    }
    next();
  }

  router.get('/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  router.get('/config', (_req, res) => {
    const store = getStore();
    const googlePlayReady = hasGooglePlayCredentials();
    res.json({
      turnstileSiteKey: process.env.VITE_TURNSTILE_SITE_KEY?.trim() || '',
      turnstileRequired: Boolean(process.env.TURNSTILE_SECRET_KEY?.trim()),
      cacheTtlHours: store.cacheSettings.ttlHours,
      providers: [...store.providers]
        .filter((p) => p.id !== 'gplaycli' && !p.hidden)
        .sort((a, b) => {
          if (a.id === 'aurora-dispenser' && b.id !== 'aurora-dispenser') return 1;
          if (b.id === 'aurora-dispenser' && a.id !== 'aurora-dispenser') return -1;
          return a.priority - b.priority;
        })
        .map((p) => ({
          id: p.id,
          name: p.name,
          enabled: p.id === 'google-play' ? p.enabled && googlePlayReady : p.enabled,
          priority: p.priority,
          sourcesLabel: p.sourcesLabel,
        })),
      countries: SUPPORTED_COUNTRIES,
      deviceProfiles: DEVICE_PROFILES.map((d) => ({
        id: d.id,
        name: d.name,
        defaultArch: d.defaultArch,
        defaultSdk: d.defaultSdk,
      })),
      androidVersions: ANDROID_VERSIONS,
      alternativeSources: ALTERNATIVE_SOURCES,
    });
  });

  router.get('/sources/verify', lookupLimiter, async (req, res) => {
    const rawPkg = typeof req.query.packageId === 'string' ? req.query.packageId.trim() : '';
    const pkgCheck = extractAndValidatePackageId(rawPkg);
    const safePackageId = pkgCheck.valid ? pkgCheck.packageId : 'org.mozilla.firefox';

    const rawTitle = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const safeTitleCheck = rawTitle ? sanitizeSearchQuery(rawTitle) : { valid: false, query: '' };
    const safeTitle = safeTitleCheck.valid ? safeTitleCheck.query : '';

    const rawEnTitle = typeof req.query.en === 'string' ? req.query.en.trim() : '';
    const safeEnCheck = rawEnTitle ? sanitizeSearchQuery(rawEnTitle) : { valid: false, query: '' };
    const safeEnTitle = safeEnCheck.valid ? safeEnCheck.query : '';

    const cacheKey = `${safePackageId.toLowerCase()}::${safeTitle.toLowerCase()}::${safeEnTitle.toLowerCase()}`;
    const now = Date.now();
    const cached = sourceVerifyCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.json({ verifiedSources: cached.results, fromCache: true });
      return;
    }

    const checks = await Promise.all(
      ALTERNATIVE_SOURCES.map(async (source) => {
        if (source.disabled) {
          return {
            id: source.id,
            url: '',
            ok: false,
            status: 0,
            disabled: true,
          };
        }

        const candidates = buildAlternativeSourceCandidates(
          source,
          safePackageId,
          safeTitle,
          safeEnTitle,
        );
        const fallbackUrl =
          candidates[0] || buildAlternativeSourceUrl(source, safePackageId, safeTitle, safeEnTitle);

        let chosenUrl = fallbackUrl;
        let finalProbe: { ok: boolean; status: number } = { ok: false, status: 0 };

        for (const candidateUrl of candidates) {
          const probe = await verifySingleAlternativeUrl(candidateUrl);
          finalProbe = probe;
          if (probe.ok) {
            chosenUrl = candidateUrl;
            break;
          }
        }

        return {
          id: source.id,
          url: chosenUrl,
          ok: finalProbe.ok,
          status: finalProbe.status,
        };
      }),
    );

    if (sourceVerifyCache.size >= 100) {
      const oldest = sourceVerifyCache.keys().next().value;
      if (oldest) sourceVerifyCache.delete(oldest);
    }
    sourceVerifyCache.set(cacheKey, {
      expiresAt: now + SOURCE_VERIFY_TTL_MS,
      results: checks,
    });

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json({ verifiedSources: checks, fromCache: false });
  });

  router.post('/sources/broken-report', reportLimiter, (req, res) => {
    const { sourceId, packageId, url } = req.body as {
      sourceId?: unknown;
      packageId?: unknown;
      url?: unknown;
    };

    const cleanSourceId = typeof sourceId === 'string' ? sourceId.trim().toLowerCase() : '';
    const matchedSource = ALTERNATIVE_SOURCES.find((s) => s.id === cleanSourceId);
    if (!matchedSource) {
      res.status(400).json({ error: 'Unknown alternative source ID.' });
      return;
    }

    const pkgCheck = extractAndValidatePackageId(packageId);
    if (!pkgCheck.valid) {
      res.status(400).json({ error: pkgCheck.error });
      return;
    }

    const rawUrl = typeof url === 'string' ? url.trim().slice(0, 500) : '';
    let safeUrl = '';
    if (rawUrl) {
      try {
        const parsedUrl = new URL(rawUrl);
        if (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:') {
          safeUrl = parsedUrl.toString();
        } else {
          res.status(400).json({ error: 'Invalid URL protocol.' });
          return;
        }
      } catch {
        res.status(400).json({ error: 'Invalid URL format.' });
        return;
      }
    }

    const entry = appendBrokenSourceReport({
      sourceId: matchedSource.id,
      sourceName: matchedSource.name,
      packageId: pkgCheck.packageId,
      url: safeUrl,
    });

    appendLog({
      level: 'warn',
      source: 'broken-source-report',
      packageId: pkgCheck.packageId,
      message: `Broken alternative link reported on ${matchedSource.name} (${matchedSource.id}): ${safeUrl || 'disabled/empty'}`,
    });

    res.status(201).json({ ok: true, id: entry.id });
  });

  router.get('/search', lookupLimiter, async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const safeLang = req.query.lang === 'en' ? 'en' : 'ar';
    const safeCountry = sanitizeCountry(req.query.country);
    const queryCheck = sanitizeSearchQuery(req.query.q);

    if (!queryCheck.valid) {
      res.status(400).json({
        error:
          safeLang === 'ar'
            ? 'أدخل اسم التطبيق للبحث (بحد أقصى 120 حرفاً).'
            : 'Please provide a valid search query (max 120 characters).',
        code: 'INVALID_SEARCH_QUERY',
      });
      return;
    }

    try {
      const { results, fromCache } = await searchPlayApps({
        query: queryCheck.query,
        lang: safeLang,
        country: safeCountry,
      });
      res.json({
        results,
        fromCache,
        query: queryCheck.query,
        lang: safeLang,
        country: safeCountry,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      appendLog({
        level: 'error',
        source: 'search',
        message: `Name search failed for "${queryCheck.query}" (${safeLang}/${safeCountry}): ${msg}`,
      });
      res.status(502).json({
        error:
          safeLang === 'ar'
            ? 'تعذّر البحث الآن، الصق الرابط مباشرة'
            : 'Search is currently unavailable. Please paste the Google Play link directly.',
        code: 'SEARCH_FAILED',
      });
    }
  });

  router.post('/lookup', lookupLimiter, async (req, res) => {
    const { input, country, lang } = req.body as {
      input?: unknown;
      country?: unknown;
      lang?: unknown;
    };

    const parsed = extractAndValidatePackageId(input);
    if (!parsed.valid) {
      res.status(400).json({ error: parsed.error, code: 'INVALID_PACKAGE_ID' });
      return;
    }

    const store = getStore();
    const blocked = store.blockedPackages.find(
      (b) => b.packageId.toLowerCase() === parsed.packageId.toLowerCase(),
    );
    if (blocked) {
      store.stats.blockedAttempts += 1;
      saveStore();
      res.status(403).json({
        error: `This package (${parsed.packageId}) is blocked by administrator policy (${blocked.reason}).`,
        code: 'PACKAGE_BLOCKED',
      });
      return;
    }

    const safeCountry = sanitizeCountry(country);
    const safeLang = lang === 'en' ? 'en' : 'ar';

    try {
      store.stats.totalLookups += 1;
      saveStore();
      const metadata = await lookupAppMetadata({
        packageId: parsed.packageId,
        country: safeCountry,
        lang: safeLang,
      });
      res.json({ app: metadata });
    } catch (err) {
      if (err instanceof PaidAppError) {
        store.stats.paidRejected += 1;
        saveStore();
        res.status(403).json({
          error:
            safeLang === 'ar'
              ? `عذراً، هذا التطبيق مدفوع (${err.priceText}). يدعم APK Hub التطبيقات والألعاب المجانية فقط ولا يوفر أي تجاوز للدفع.`
              : `This is a paid app (${err.priceText}). APK Hub strictly supports free apps and games only.`,
          code: 'PAID_APP_REJECTED',
        });
        return;
      }
      if (err instanceof AppNotFoundError) {
        res.status(404).json({
          error:
            safeLang === 'ar'
              ? `لم يتم العثور على الحزمة (${parsed.packageId}) في Google Play أو F-Droid. تحقق من اسم الحزمة أو جرب المصادر البديلة.`
              : `Package "${parsed.packageId}" was not found on Google Play or F-Droid. Verify the package ID or check Alternative Sources.`,
          code: 'APP_NOT_FOUND',
          packageId: parsed.packageId,
        });
        return;
      }

      const msg = err instanceof Error ? err.message : String(err);
      appendLog({
        level: 'error',
        source: 'lookup',
        packageId: parsed.packageId,
        message: msg,
      });
      res.status(502).json({
        error: 'Failed to retrieve public store metadata.',
        code: 'METADATA_FETCH_FAILED',
      });
    }
  });

  router.post('/download/start', downloadLimiter, async (req, res) => {
    const { input, arch, androidApi, country, deviceProfileId, format, turnstileToken, lang } =
      req.body as {
        input?: unknown;
        arch?: unknown;
        androidApi?: unknown;
        country?: unknown;
        deviceProfileId?: unknown;
        format?: unknown;
        turnstileToken?: unknown;
        lang?: unknown;
      };

    const parsed = extractAndValidatePackageId(input);
    if (!parsed.valid) {
      res.status(400).json({ error: parsed.error, code: 'INVALID_PACKAGE_ID' });
      return;
    }

    const clientIp = getClientIp(req);
    const captchaValid = await verifyTurnstileToken(turnstileToken, clientIp);
    if (!captchaValid) {
      res.status(403).json({
        error: 'Captcha verification failed. Please complete the Turnstile check.',
        code: 'CAPTCHA_FAILED',
      });
      return;
    }

    const store = getStore();
    const blocked = store.blockedPackages.find(
      (b) => b.packageId.toLowerCase() === parsed.packageId.toLowerCase(),
    );
    if (blocked) {
      store.stats.blockedAttempts += 1;
      saveStore();
      res.status(403).json({
        error: `Package ${parsed.packageId} is blocked (${blocked.reason}).`,
        code: 'PACKAGE_BLOCKED',
      });
      return;
    }

    const safeCountry = sanitizeCountry(country);
    const safeLang = lang === 'en' ? 'en' : 'ar';

    // Mandatory server-side Free-Only check before triggering download
    let appTitle = parsed.packageId;
    let estimatedSizeBytes: number | null = null;
    try {
      const meta = await lookupAppMetadata({
        packageId: parsed.packageId,
        country: safeCountry,
        lang: safeLang,
      });
      appTitle = meta.title;
      estimatedSizeBytes =
        typeof meta.estimatedSizeBytes === 'number' && meta.estimatedSizeBytes > 0
          ? meta.estimatedSizeBytes
          : null;
      if (!meta.isFree) {
        store.stats.paidRejected += 1;
        saveStore();
        res.status(403).json({
          error: 'Paid apps are strictly rejected.',
          code: 'PAID_APP_REJECTED',
        });
        return;
      }
    } catch (err) {
      if (err instanceof PaidAppError) {
        store.stats.paidRejected += 1;
        saveStore();
        res.status(403).json({
          error:
            safeLang === 'ar'
              ? `هذا التطبيق مدفوع (${err.priceText}) ولا يمكن تحميله.`
              : `Paid app (${err.priceText}) rejected. Free apps only.`,
          code: 'PAID_APP_REJECTED',
        });
        return;
      }
      // If lookup fails transiently, still allow F-Droid/apkeep if package exists on alternative mirror,
      // except if we explicitly know it is paid.
    }

    const safeArch = sanitizeArch(arch);
    const safeApi = sanitizeAndroidApi(androidApi);
    const safeDevice = sanitizeDeviceProfileId(deviceProfileId);
    const safeFormat = format === 'xapk' ? 'xapk' : 'apk';

    // Pre-flight fs.statfs check before starting a new non-cached download job
    const cached = findValidCacheEntry(parsed.packageId, safeArch, safeApi, safeFormat);
    if (!cached) {
      const diskCheck = await checkDiskSpaceForDownload(estimatedSizeBytes);
      if (!diskCheck.ok) {
        appendLog({
          level: 'warn',
          source: 'disk-space',
          packageId: parsed.packageId,
          message: `Pre-flight disk check rejected ${parsed.packageId}: free ${diskCheck.freeMb} MB <= required ${diskCheck.requiredMb} MB.`,
        });
        res.json({ job: buildInsufficientDiskJobEvent(parsed.packageId, diskCheck) });
        return;
      }
    }

    const job = startDownloadJob({
      packageId: parsed.packageId,
      appTitle,
      arch: safeArch,
      androidApi: safeApi,
      country: safeCountry,
      deviceProfileId: safeDevice,
      preferredFormat: safeFormat,
      estimatedSizeBytes,
    });

    res.json({ job });
  });

  router.post('/download/cancel/:jobId', (req, res) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^[a-zA-Z0-9-]{8,64}$/.test(jobId)) {
      res.status(400).json({ error: 'Invalid job identifier.' });
      return;
    }
    const result = cancelDownloadJob(jobId);
    if (!result.cancelled) {
      res.status(404).json({ error: 'Download job not found or already expired.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, job: result.event });
  });

  router.get('/download/status/:jobId', (req, res) => {
    const jobId = String(req.params.jobId || '').trim();
    const record = getJobRecord(jobId);
    if (!record) {
      res.status(404).json({ error: 'Download job not found or expired.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ job: record.latestEvent });
  });

  router.get('/download/progress/:jobId', (req, res) => {
    const jobId = String(req.params.jobId || '').trim();
    const record = getJobRecord(jobId);

    if (!record) {
      res.status(404).json({ error: 'Download job not found or expired.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const sendEvent = (data: unknown) => {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent(record.latestEvent);

    if (record.latestEvent.status === 'completed' || record.latestEvent.status === 'failed') {
      res.end();
      return;
    }

    const listener = (event: { status: string }) => {
      sendEvent(event);
      if (event.status === 'completed' || event.status === 'failed') {
        record.emitter.off('update', listener);
        res.end();
      }
    };

    record.emitter.on('update', listener);
    req.on('close', () => {
      record.emitter.off('update', listener);
    });
  });

  router.get('/download/file/:cacheKey', (req, res) => {
    const cacheKey = String(req.params.cacheKey || '').trim();
    const found = getCacheEntryByKey(cacheKey);
    if (!found) {
      res.status(404).json({ error: 'Cached file expired or not found.' });
      return;
    }

    const { entry, filePath } = found;
    let fileSize = entry.sizeBytes;
    try {
      fileSize = fs.statSync(filePath).size;
    } catch {
      res.status(404).json({ error: 'Cached file expired or not found.' });
      return;
    }

    const isXapk =
      entry.filename.toLowerCase().endsWith('.xapk') ||
      entry.filename.toLowerCase().endsWith('.apks') ||
      entry.format.toUpperCase().includes('XAPK');

    const mimeType = isXapk ? 'application/octet-stream' : 'application/vnd.android.package-archive';

    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', buildContentDisposition(entry.filename));
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-File-SHA256', entry.sha256);

    let start = 0;
    let end = Math.max(0, fileSize - 1);
    let isPartial = false;

    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string' && rangeHeader.trim()) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (!match || (match[1] === '' && match[2] === '') || fileSize === 0) {
        res.status(416);
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        res.end();
        return;
      }

      if (match[1] === '') {
        const suffixLen = Number(match[2]);
        if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) {
          res.status(416);
          res.setHeader('Content-Range', `bytes */${fileSize}`);
          res.end();
          return;
        }
        start = Math.max(0, fileSize - suffixLen);
        end = fileSize - 1;
      } else {
        start = Number(match[1]);
        end = match[2] === '' ? fileSize - 1 : Math.min(fileSize - 1, Number(match[2]));
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 0 ||
          start >= fileSize ||
          end < start
        ) {
          res.status(416);
          res.setHeader('Content-Range', `bytes */${fileSize}`);
          res.end();
          return;
        }
      }
      isPartial = true;
    }

    const contentLength = fileSize === 0 ? 0 : end - start + 1;
    if (isPartial) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
    } else {
      res.status(200);
    }
    res.setHeader('Content-Length', String(contentLength));

    if (req.method === 'HEAD' || contentLength === 0) {
      res.end();
      return;
    }

    const stream = fs.createReadStream(
      filePath,
      isPartial ? { start, end, highWaterMark: 64 * 1024 } : { highWaterMark: 64 * 1024 },
    );
    stream.on('error', (err) => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to read cached file stream.' });
      } else {
        res.destroy(err);
      }
    });
    res.on('close', () => {
      if (!stream.destroyed) {
        stream.destroy();
      }
    });
    stream.pipe(res);
  });

  router.post('/reports', reportLimiter, (req, res) => {
    const { packageId, type, email, details } = req.body as {
      packageId?: unknown;
      type?: unknown;
      email?: unknown;
      details?: unknown;
    };

    const parsed = extractAndValidatePackageId(packageId);
    if (!parsed.valid) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const safeType: 'dmca' | 'malware' | 'paid' | 'other' =
      type === 'dmca' || type === 'malware' || type === 'paid' || type === 'other'
        ? type
        : 'other';

    const safeEmail = typeof email === 'string' ? email.trim().slice(0, 120) : '';
    const safeDetails = typeof details === 'string' ? details.trim().slice(0, 1000) : '';

    if (!safeDetails) {
      res.status(400).json({ error: 'Please include report details.' });
      return;
    }

    const store = getStore();
    const entry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      packageId: parsed.packageId,
      type: safeType,
      email: safeEmail,
      details: safeDetails,
      status: 'open' as const,
    };

    store.reports.unshift(entry);
    if (store.reports.length > 200) {
      store.reports = store.reports.slice(0, 200);
    }
    saveStore();

    res.status(201).json({ ok: true, reportId: entry.id });
  });

  // --- Admin Auth & Management ---

  router.get('/admin/status', (_req, res) => {
    const hasEnvPassword = Boolean(process.env.ADMIN_PASSWORD?.trim());
    const configured = isAdminConfigured();
    res.json({
      configured,
      needsSetup: !configured && !hasEnvPassword,
      usingEnvPassword: hasEnvPassword,
      turnstileRequiredForAdmin: false,
    });
  });

  router.post('/admin/setup', authLimiter, (req, res) => {
    if (isAdminConfigured()) {
      res.status(409).json({ error: 'Admin password is already configured.' });
      return;
    }
    const { password } = req.body as { password?: unknown };
    if (typeof password !== 'string' || password.trim().length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }
    const store = getStore();
    store.adminPasswordHash = hashPassword(password.trim());
    saveStore();
    const token = signAdminToken();
    res.json({ token });
  });

  router.post('/admin/login', authLimiter, (req, res) => {
    if (!isAdminConfigured()) {
      res.status(400).json({ error: 'Admin password has not been claimed yet.', needsSetup: true });
      return;
    }
    // Admin login intentionally does not depend on Turnstile when TURNSTILE_SECRET_KEY is absent
    const { password } = req.body as { password?: unknown };
    if (typeof password !== 'string' || !password) {
      res.status(400).json({ error: 'Password is required.' });
      return;
    }
    if (!verifyAdminCredential(password)) {
      res.status(401).json({ error: 'Invalid admin password.' });
      return;
    }
    const token = signAdminToken();
    res.json({ token });
  });

  router.post('/admin/logout', (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (token) {
      revokeAdminToken(token);
    }
    res.json({ ok: true });
  });

  router.get('/admin/dashboard', requireAdmin, async (_req, res) => {
    const store = getStore();
    const availability = await getProvidersAvailability();
    const cacheInfo = listCacheEntries();

    const envOverrides: Record<string, boolean> = {
      DEFAULT: Boolean(process.env.PROXY_DEFAULT?.trim()),
    };
    for (const c of SUPPORTED_COUNTRIES) {
      envOverrides[c.code] = Boolean(process.env[`PROXY_${c.code}`]?.trim());
    }

    const googlePlayReady = hasGooglePlayCredentials();

    res.json({
      stats: {
        ...store.stats,
        cacheCount: cacheInfo.entries.length,
        cacheTotalBytes: cacheInfo.totalBytes,
      },
      providers: store.providers
        .map((p) => ({
          ...p,
          enabled:
            p.id === 'gplaycli'
              ? false
              : p.id === 'google-play'
                ? p.enabled && googlePlayReady
                : p.enabled,
          binaryAvailable:
            p.id === 'gplaycli'
              ? false
              : p.id === 'google-play'
                ? Boolean(availability[p.id] && googlePlayReady)
                : (availability[p.id] ?? false),
        }))
        .sort((a, b) => a.priority - b.priority),
      blockedPackages: store.blockedPackages,
      errorLogs: store.errorLogs,
      downloadLogs: store.downloadLogs,
      reports: store.reports,
      brokenSourceReports: store.brokenSourceReports,
      brokenSourceSummary: getBrokenSourceSummary(),
      cacheEntries: cacheInfo.entries,
      lastRejectedFile: getLastRejectedFile()?.info ?? null,
      cacheSettings: store.cacheSettings,
      proxies: {
        defaultProxy: store.proxies.defaultProxy,
        byCountry: store.proxies.byCountry,
        envOverrides,
      },
    });
  });

  router.get('/admin/rejected-file/download', requireAdmin, (req, res) => {
    const found = getLastRejectedFile();
    if (!found) {
      res.status(404).json({ error: 'No rejected file retained or 10-minute expiry elapsed.' });
      return;
    }

    const { info, filePath } = found;
    let fileSize = info.sizeBytes;
    try {
      fileSize = fs.statSync(filePath).size;
    } catch {
      res.status(404).json({ error: 'Rejected file no longer exists on disk.' });
      return;
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', buildContentDisposition(info.filename));
    res.setHeader('Content-Length', String(fileSize));

    if (req.method === 'HEAD' || fileSize === 0) {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
    stream.on('error', (err) => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream rejected file.' });
      } else {
        res.destroy(err);
      }
    });
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.pipe(res);
  });

  router.patch('/admin/providers/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id || '');
    const { enabled, priority } = req.body as { enabled?: unknown; priority?: unknown };
    const store = getStore();
    const target = store.providers.find((p) => p.id === id);
    if (!target) {
      res.status(404).json({ error: 'Provider not found.' });
      return;
    }
    if (target.id === 'gplaycli') {
      target.enabled = false;
      saveStore();
      res.status(400).json({ error: 'gplaycli is permanently disabled and cannot be enabled.' });
      return;
    }
    if (target.id === 'google-play' && enabled === true && !hasGooglePlayCredentials()) {
      res.status(400).json({
        error: 'GOOGLE_EMAIL and GOOGLE_AAS_TOKEN environment variables are required to enable google-play.',
      });
      return;
    }
    if (typeof enabled === 'boolean') target.enabled = enabled;
    if (typeof priority === 'number' && Number.isInteger(priority) && priority >= 1 && priority <= 20) {
      target.priority = priority;
    }
    saveStore();
    res.json({ provider: target });
  });

  router.post('/admin/blocklist', requireAdmin, (req, res) => {
    const { packageId, reason } = req.body as { packageId?: unknown; reason?: unknown };
    const parsed = extractAndValidatePackageId(packageId);
    if (!parsed.valid) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const store = getStore();
    const exists = store.blockedPackages.some(
      (b) => b.packageId.toLowerCase() === parsed.packageId.toLowerCase(),
    );
    if (!exists) {
      store.blockedPackages.unshift({
        packageId: parsed.packageId,
        reason: typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 200) : 'Blocked by Admin',
        blockedAt: new Date().toISOString(),
      });
      saveStore();
    }
    res.json({ blockedPackages: store.blockedPackages });
  });

  router.delete('/admin/blocklist/:packageId', requireAdmin, (req, res) => {
    const targetPkg = String(req.params.packageId || '').trim().toLowerCase();
    const store = getStore();
    store.blockedPackages = store.blockedPackages.filter(
      (b) => b.packageId.toLowerCase() !== targetPkg,
    );
    saveStore();
    res.json({ blockedPackages: store.blockedPackages });
  });

  router.put('/admin/proxies', requireAdmin, (req, res) => {
    const { defaultProxy, byCountry } = req.body as {
      defaultProxy?: unknown;
      byCountry?: unknown;
    };
    const store = getStore();

    if (typeof defaultProxy === 'string') {
      const check = validateProxyUrl(defaultProxy);
      if (!check.valid) {
        res.status(400).json({ error: check.error });
        return;
      }
      store.proxies.defaultProxy = check.normalized;
    }

    if (byCountry && typeof byCountry === 'object') {
      const nextByCountry: Record<string, string> = {};
      for (const [code, val] of Object.entries(byCountry as Record<string, unknown>)) {
        if (typeof val !== 'string') continue;
        const safeCode = sanitizeCountry(code);
        const check = validateProxyUrl(val);
        if (!check.valid) {
          res.status(400).json({ error: `${safeCode}: ${check.error}` });
          return;
        }
        if (check.normalized) {
          nextByCountry[safeCode] = check.normalized;
        }
      }
      store.proxies.byCountry = nextByCountry;
    }

    saveStore();
    res.json({ proxies: store.proxies });
  });

  router.put('/admin/cache-settings', requireAdmin, (req, res) => {
    const { ttlHours, maxEntries } = req.body as { ttlHours?: unknown; maxEntries?: unknown };
    const store = getStore();
    if (typeof ttlHours === 'number' && Number.isInteger(ttlHours) && ttlHours >= 1 && ttlHours <= 168) {
      store.cacheSettings.ttlHours = ttlHours;
    }
    if (typeof maxEntries === 'number' && Number.isInteger(maxEntries) && maxEntries >= 10 && maxEntries <= 1000) {
      store.cacheSettings.maxEntries = maxEntries;
    }
    saveStore();
    res.json({ cacheSettings: store.cacheSettings });
  });

  router.post('/admin/cache/cleanup', requireAdmin, (req, res) => {
    const { purgeAll } = req.body as { purgeAll?: boolean };
    const result = cleanupExpiredCache(Boolean(purgeAll));
    res.json(result);
  });

  router.delete('/admin/logs', requireAdmin, (_req, res) => {
    const store = getStore();
    store.errorLogs = [];
    saveStore();
    res.json({ ok: true });
  });

  router.delete('/admin/download-logs', requireAdmin, (_req, res) => {
    const store = getStore();
    store.downloadLogs = [];
    saveStore();
    res.json({ ok: true });
  });

  router.patch('/admin/reports/:id', requireAdmin, (req, res) => {
    const id = String(req.params.id || '');
    const { status } = req.body as { status?: unknown };
    const store = getStore();
    const report = store.reports.find((r) => r.id === id);
    if (!report) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }
    if (status === 'open' || status === 'resolved') {
      report.status = status;
      saveStore();
    }
    res.json({ report });
  });

  router.delete('/admin/broken-sources', requireAdmin, (_req, res) => {
    clearBrokenSourceReports();
    res.json({ ok: true });
  });

  router.delete('/admin/broken-sources/:sourceId', requireAdmin, (req, res) => {
    const sourceId = String(req.params.sourceId || '').trim().toLowerCase();
    clearBrokenSourceReports(sourceId);
    res.json({ ok: true });
  });

  return router;
}
