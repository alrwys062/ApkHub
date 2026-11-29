import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import { ProxyAgent } from 'undici';
import type { ArchType } from '../../shared/types.ts';
import { SUPPORTED_COUNTRIES, DEVICE_PROFILES } from '../../shared/deviceProfiles.ts';

const PACKAGE_ID_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
const COUNTRY_CODES = new Set(SUPPORTED_COUNTRIES.map((c) => c.code));
const DEVICE_IDS = new Set(DEVICE_PROFILES.map((d) => d.id));

export function extractAndValidatePackageId(rawInput: unknown): {
  valid: boolean;
  packageId: string;
  error?: string;
} {
  if (typeof rawInput !== 'string') {
    return { valid: false, packageId: '', error: 'Package ID or Google Play URL must be a string.' };
  }

  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 512) {
    return { valid: false, packageId: '', error: 'Input is empty or exceeds maximum length.' };
  }

  let candidate = trimmed;

  // Attempt URL parsing if input looks like a URL or market:// URI
  if (trimmed.includes('://') || trimmed.includes('play.google.com') || trimmed.includes('id=')) {
    try {
      const normalized = trimmed.startsWith('play.google.com') ? `https://${trimmed}` : trimmed;
      const parsed = new URL(normalized);
      const idParam = parsed.searchParams.get('id');
      if (idParam) {
        candidate = idParam.trim();
      }
    } catch {
      const match = trimmed.match(/[?&]id=([a-zA-Z0-9_.]+)/);
      if (match?.[1]) {
        candidate = match[1];
      }
    }
  }

  if (candidate.length > 150 || !PACKAGE_ID_REGEX.test(candidate)) {
    return {
      valid: false,
      packageId: '',
      error: 'Invalid Android package name format (expected e.g. com.example.app).',
    };
  }

  return { valid: true, packageId: candidate };
}

/**
 * Sanitizes free-text app search queries across ALL languages (Arabic, English, Turkish, Cyrillic, CJK, etc.).
 * Blocks/strips ONLY injection & shell characters (`< > " ' ; \` and shell operators `` ` ``, `$(`, `&&`, `||`, `|`)
 * without removing valid non-Arabic Unicode characters.
 */
export function sanitizeSearchQuery(rawInput: unknown): {
  valid: boolean;
  query: string;
  error?: string;
} {
  if (typeof rawInput !== 'string') {
    return { valid: false, query: '', error: 'Search query must be a string.' };
  }

  const cleaned = rawInput
    .replace(/\u0000/g, '')
    .replace(/\$\(/g, ' ')
    .replace(/&&|\|\|/g, ' ')
    .replace(/[<>"';\\`|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || cleaned.length > 120) {
    return {
      valid: false,
      query: '',
      error: 'Search query is empty or exceeds 120 characters.',
    };
  }

  return { valid: true, query: cleaned };
}

export function sanitizeArch(arch: unknown): ArchType {
  return arch === 'armeabi-v7a' ? 'armeabi-v7a' : 'arm64-v8a';
}

export function sanitizeAndroidApi(api: unknown): number {
  const num = Number(api);
  if (Number.isInteger(num) && num >= 21 && num <= 36) {
    return num;
  }
  return 34;
}

export function sanitizeCountry(country: unknown): string {
  if (typeof country === 'string') {
    const upper = country.trim().toUpperCase();
    if (COUNTRY_CODES.has(upper)) {
      return upper;
    }
  }
  return 'US';
}

export function sanitizeDeviceProfileId(deviceId: unknown): string {
  if (typeof deviceId === 'string' && DEVICE_IDS.has(deviceId)) {
    return deviceId;
  }
  return 'pixel_8_pro';
}

export function resolveConfinedPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, ...segments);
  if (target !== resolvedBase && !target.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path traversal attempt blocked.');
  }
  return target;
}

export function validateProxyUrl(rawUrl: string): { valid: boolean; normalized: string; error?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: true, normalized: '' };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, normalized: '', error: 'Proxy URL must start with http:// or https://' };
    }
    const host = parsed.hostname.toLowerCase();
    if (host === '169.254.169.254' || host === 'metadata.google.internal') {
      return { valid: false, normalized: '', error: 'Blocked metadata host in proxy URL.' };
    }
    return { valid: true, normalized: parsed.toString().replace(/\/$/, '') };
  } catch {
    return { valid: false, normalized: '', error: 'Malformed proxy URL.' };
  }
}

export function resolveProxyUrlForCountry(
  country: string,
  storeProxies: { defaultProxy: string; byCountry: Record<string, string> },
): string {
  const upper = country.toUpperCase();
  const envCountryKey = `PROXY_${upper}`;
  const envCountryVal = process.env[envCountryKey]?.trim();
  if (envCountryVal) return envCountryVal;

  const storeCountryVal = storeProxies.byCountry[upper]?.trim();
  if (storeCountryVal) return storeCountryVal;

  const envDefault = process.env.PROXY_DEFAULT?.trim();
  if (envDefault) return envDefault;

  return storeProxies.defaultProxy?.trim() || '';
}

export function createProxyDispatcher(proxyUrl: string): ProxyAgent | undefined {
  if (!proxyUrl) return undefined;
  const check = validateProxyUrl(proxyUrl);
  if (!check.valid || !check.normalized) return undefined;
  return new ProxyAgent(check.normalized);
}

export async function verifyTurnstileToken(token: unknown, remoteIp: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) {
    // Turnstile not configured in environment; allow graceful operation
    return true;
  }
  if (typeof token !== 'string' || !token.trim()) {
    return false;
  }
  try {
    const body = new URLSearchParams({
      secret,
      response: token.trim(),
      remoteip: remoteIp,
    });
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!response.ok) return false;
    const data = (await response.json()) as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export function createRateLimiter(options: { windowMs: number; max: number; message: string }) {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  // Periodic sweep to keep memory bounded
  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }, Math.max(options.windowMs, 60_000));
  sweepTimer.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = getClientIp(req);
    const now = Date.now();
    const existing = buckets.get(ip);

    if (!existing || existing.resetAt <= now) {
      buckets.set(ip, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (existing.count >= options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: options.message,
        code: 'RATE_LIMITED',
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    existing.count += 1;
    next();
  };
}
