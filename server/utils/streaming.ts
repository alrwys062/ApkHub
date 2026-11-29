import fs from 'node:fs';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { getMaxPackageBytes } from './storageConfig.ts';

export class FileTooLargeError extends Error {
  sizeBytes: number;
  limitBytes: number;

  constructor(sizeBytes: number, limitBytes = getMaxPackageBytes()) {
    const mb = (sizeBytes / (1024 * 1024)).toFixed(1);
    const limitMb = Math.round(limitBytes / (1024 * 1024));
    super(`File size (${mb} MB) exceeds maximum allowed limit (${limitMb} MB).`);
    this.name = 'FileTooLargeError';
    this.sizeBytes = sizeBytes;
    this.limitBytes = limitBytes;
  }
}

export class StreamStalledError extends Error {
  constructor(seconds: number) {
    super(`Stalled: downloaded file size did not increase for ${seconds}s`);
    this.name = 'StreamStalledError';
  }
}

/**
 * Streams a fetch Response body directly to `destPath` while computing SHA256 on the fly
 * and enforcing `maxBytes` + 60s stall timeout without buffering the file in RAM.
 */
export async function streamWebBodyToFileWithSha256(params: {
  body: WebReadableStream<Uint8Array> | null;
  contentLengthHeader?: string | null;
  destPath: string;
  maxBytes?: number;
  stallTimeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (
    downloadedBytes: number,
    totalBytes: number | null,
    speedBytesPerSec: number,
  ) => void;
}): Promise<{ sizeBytes: number; sha256: string }> {
  const {
    body,
    contentLengthHeader,
    destPath,
    maxBytes = getMaxPackageBytes(),
    stallTimeoutMs = 60_000,
    signal,
    onProgress,
  } = params;

  const parsedLen = contentLengthHeader ? Number(contentLengthHeader) : NaN;
  const totalBytes = Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : null;

  if (totalBytes !== null && totalBytes > maxBytes) {
    throw new FileTooLargeError(totalBytes, maxBytes);
  }

  if (!body) {
    throw new Error('Upstream response returned an empty stream body.');
  }

  const hash = crypto.createHash('sha256');
  let downloadedBytes = 0;
  let lastProgressAt = 0;
  let lastSampleAt = Date.now();
  let lastSampleBytes = 0;
  let currentSpeed = 0;
  let lastGrowthAt = Date.now();

  const stallController = new AbortController();
  const combinedSignal = signal
    ? AbortSignal.any([signal, stallController.signal])
    : stallController.signal;

  const stallTimer = setInterval(() => {
    if (Date.now() - lastGrowthAt >= stallTimeoutMs) {
      stallController.abort(new StreamStalledError(Math.round(stallTimeoutMs / 1000)));
    }
  }, 1000);

  const meterAndHash = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      downloadedBytes += chunk.length;
      if (chunk.length > 0) {
        lastGrowthAt = Date.now();
      }
      if (downloadedBytes > maxBytes) {
        callback(new FileTooLargeError(downloadedBytes, maxBytes));
        return;
      }
      hash.update(chunk);

      const now = Date.now();
      const dtSec = (now - lastSampleAt) / 1000;
      if (dtSec >= 1) {
        currentSpeed = Math.max(0, Math.round((downloadedBytes - lastSampleBytes) / dtSec));
        lastSampleAt = now;
        lastSampleBytes = downloadedBytes;
      }

      if (onProgress && now - lastProgressAt >= 400) {
        lastProgressAt = now;
        onProgress(downloadedBytes, totalBytes, currentSpeed);
      }

      callback(null, chunk);
    },
  });

  const readable = Readable.fromWeb(body);
  const writer = fs.createWriteStream(destPath, { highWaterMark: 64 * 1024 });

  try {
    await pipeline(readable, meterAndHash, writer, { signal: combinedSignal });
    if (onProgress) {
      onProgress(downloadedBytes, totalBytes, currentSpeed);
    }
    return {
      sizeBytes: downloadedBytes,
      sha256: hash.digest('hex'),
    };
  } catch (err) {
    try {
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
    } catch {
      // ignore partial cleanup failure
    }
    if (stallController.signal.aborted && stallController.signal.reason instanceof StreamStalledError) {
      throw stallController.signal.reason;
    }
    throw err;
  } finally {
    clearInterval(stallTimer);
  }
}

export async function computeFileSha256Stream(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/**
 * Copies `sourcePath` to `destPath` using Node streams while calculating SHA256 in a single pass.
 */
export async function copyFileWithSha256Stream(
  sourcePath: string,
  destPath: string,
): Promise<{ sizeBytes: number; sha256: string }> {
  const hash = crypto.createHash('sha256');
  let sizeBytes = 0;

  const hasher = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      sizeBytes += chunk.length;
      hash.update(chunk);
      callback(null, chunk);
    },
  });

  await pipeline(
    fs.createReadStream(sourcePath, { highWaterMark: 64 * 1024 }),
    hasher,
    fs.createWriteStream(destPath, { highWaterMark: 64 * 1024 }),
  );

  return {
    sizeBytes,
    sha256: hash.digest('hex'),
  };
}

/**
 * Moves `sourcePath` into `destPath` via instant atomic `rename` when on the same filesystem
 * (zero duplicate multi-GB disk copy), falling back to streaming copy + delete across mounts.
 */
export async function moveOrStreamFileWithSha256(
  sourcePath: string,
  destPath: string,
  precomputedSha256?: string | null,
): Promise<{ sizeBytes: number; sha256: string }> {
  try {
    fs.renameSync(sourcePath, destPath);
    const sizeBytes = fs.statSync(destPath).size;
    const sha256 =
      precomputedSha256 && /^[a-f0-9]{64}$/i.test(precomputedSha256)
        ? precomputedSha256
        : await computeFileSha256Stream(destPath);
    return { sizeBytes, sha256 };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EXDEV') {
      throw err;
    }
    const result = await copyFileWithSha256Stream(sourcePath, destPath);
    try {
      if (fs.existsSync(sourcePath)) fs.unlinkSync(sourcePath);
    } catch {
      // ignore cleanup error
    }
    return result;
  }
}
