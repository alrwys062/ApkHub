import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import yazl from 'yazl';
import type { ArchType, FileAnalysisMetadata } from '../../shared/types.ts';
import { buildDownloadFilename, sanitizeVersionForFilename } from '../../shared/filename.ts';
import { getMaxPackageBytes, getTmpBaseDir } from './storageConfig.ts';
import { FileTooLargeError } from './streaming.ts';

export interface BundledOutput {
  filePath: string;
  filename: string;
  format: string;
  extension: 'apk' | 'xapk';
  sizeBytes: number;
  isValidZip: boolean;
  zipError?: string;
  versionName: string | null;
  fileAppName: string | null;
  filePackageName: string | null;
  versionCode: string | null;
  minSdk: number | null;
  targetSdk: number | null;
  libArchs: string[];
  isSplitArchive: boolean;
  includesObb: boolean;
  splitCount: number;
}

export interface ArchiveInspectionResult {
  isValidZip: boolean;
  zipError?: string;
  isXapk: boolean;
  extension: 'apk' | 'xapk';
  format: 'APK' | 'XAPK' | 'XAPK+OBB';
  splitCount: number;
  includesObb: boolean;
  hasManifestJson: boolean;
  filePackageName: string | null;
  fileAppName: string | null;
  versionName: string | null;
  versionCode: string | null;
  minSdk: number | null;
  targetSdk: number | null;
  libArchs: string[];
}

export interface ArchEvaluationResult {
  isValidZip: boolean;
  foundAbis: string[];
  noNativeLib: boolean;
  exactMatch: boolean;
  hasAnyArm: boolean;
  acceptable: boolean;
  archWarningAr: string | null;
  archWarningEn: string | null;
  reason?: string;
}

export interface ArchVerificationResult {
  valid: boolean;
  foundAbis: string[];
  noNativeLib: boolean;
  exactMatch?: boolean;
  hasAnyArm?: boolean;
  archWarningAr?: string | null;
  archWarningEn?: string | null;
  reason?: string;
}

function openZipDisk(filePath: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(err || new Error('Failed to open ZIP archive'));
        return;
      }
      resolve(zipfile);
    });
  });
}

function openEntryStream(zipfile: yauzl.ZipFile, entry: yauzl.Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (err, stream) => {
      if (err || !stream) {
        reject(err || new Error(`Failed to open entry stream: ${entry.fileName}`));
        return;
      }
      resolve(stream);
    });
  });
}

function readSmallEntryBuffer(
  zipfile: yauzl.ZipFile,
  entry: yauzl.Entry,
  maxBytes = 4 * 1024 * 1024,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (err, stream) => {
      if (err || !stream) {
        reject(err || new Error(`Failed to read entry: ${entry.fileName}`));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      stream.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          stream.destroy(new Error(`Entry ${entry.fileName} exceeds ${maxBytes} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  });
}

async function streamEntryToTempFile(
  zipfile: yauzl.ZipFile,
  entry: yauzl.Entry,
  destPath: string,
): Promise<void> {
  const stream = await openEntryStream(zipfile, entry);
  await pipeline(stream, fs.createWriteStream(destPath, { highWaterMark: 64 * 1024 }));
}

async function bundleSplitArtifactsStreaming(params: {
  apkFiles: string[];
  obbFiles: string[];
  packageId: string;
  appTitle: string;
  reportedVersion?: string | null;
  outPath: string;
}): Promise<{ splitCount: number; includesObb: boolean }> {
  const { apkFiles, obbFiles, packageId, appTitle, reportedVersion, outPath } = params;
  const totalInputBytes = [...apkFiles, ...obbFiles].reduce((sum, f) => {
    try {
      return sum + fs.statSync(f).size;
    } catch {
      return sum;
    }
  }, 0);

  const maxBytes = getMaxPackageBytes();
  if (totalInputBytes > maxBytes) {
    throw new FileTooLargeError(totalInputBytes, maxBytes);
  }

  const zip = new yazl.ZipFile();
  const splitManifest: Array<{ file: string; id: string }> = [];

  for (let i = 0; i < apkFiles.length; i += 1) {
    const apkPath = apkFiles[i];
    const baseName = path.basename(apkPath);
    zip.addFile(apkPath, baseName, { compress: false });
    splitManifest.push({
      file: baseName,
      id: i === 0 ? 'base' : baseName.replace(/\.apk$/i, ''),
    });
  }

  const expansions: Array<{ file: string; install_location: string; install_path: string }> = [];
  for (const obbPath of obbFiles) {
    const baseName = path.basename(obbPath);
    const installPath = `Android/obb/${packageId}/${baseName}`;
    zip.addFile(obbPath, installPath, { compress: false });
    expansions.push({
      file: installPath,
      install_location: 'EXTERNAL_STORAGE',
      install_path: installPath,
    });
  }

  const manifest: Record<string, unknown> = {
    xapk_version: 2,
    package_name: packageId,
    name: appTitle || packageId,
    split_apks: splitManifest,
    ...(expansions.length > 0 ? { expansions } : {}),
  };
  const cleanReported = sanitizeVersionForFilename(reportedVersion);
  if (cleanReported) {
    manifest.version_name = cleanReported;
  }

  zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'), 'manifest.json', {
    compress: false,
  });
  zip.end();

  try {
    await pipeline(zip.outputStream, fs.createWriteStream(outPath, { highWaterMark: 64 * 1024 }));
  } finally {
    // Remove original split APKs / OBB parts immediately once streamed into XAPK
    const resolvedOut = path.resolve(outPath);
    for (const partPath of [...apkFiles, ...obbFiles]) {
      if (path.resolve(partPath) === resolvedOut) continue;
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {
        // ignore cleanup failure
      }
    }
  }

  const outStat = fs.statSync(outPath);
  if (outStat.size > maxBytes) {
    fs.rmSync(outPath, { force: true });
    throw new FileTooLargeError(outStat.size, maxBytes);
  }

  return {
    splitCount: apkFiles.length,
    includesObb: obbFiles.length > 0,
  };
}

/**
 * Inspects files produced by a provider in `workDir` strictly via streaming ZIP readers (`yauzl`)
 * and streaming ZIP writers (`yazl`), never loading whole archives into RAM.
 */
export async function finalizeDownloadedArtifacts(params: {
  packageId: string;
  appTitle: string;
  workDir: string;
  preferredFormat: 'apk' | 'xapk';
  reportedVersion?: string | null;
}): Promise<BundledOutput | null> {
  const { packageId, appTitle, workDir } = params;
  if (!fs.existsSync(workDir)) return null;

  const entries = walkFiles(workDir);
  if (entries.length === 0) return null;

  let producedPath = '';
  let includesObbHint = false;
  let splitCountHint = 1;

  const maxBytes = getMaxPackageBytes();
  const xapkCandidates = entries
    .filter((f) => f.toLowerCase().endsWith('.xapk') || f.toLowerCase().endsWith('.apks'))
    .sort((a, b) => {
      try {
        return fs.statSync(b).size - fs.statSync(a).size;
      } catch {
        return 0;
      }
    });

  if (xapkCandidates.length > 0) {
    const xapkFile = xapkCandidates[0];
    const stat = fs.statSync(xapkFile);
    if (stat.size > maxBytes) {
      throw new FileTooLargeError(stat.size, maxBytes);
    }
    producedPath = xapkFile;
  } else {
    const apkFiles = entries.filter((f) => f.toLowerCase().endsWith('.apk'));
    const obbFiles = entries.filter((f) => f.toLowerCase().endsWith('.obb'));

    if (apkFiles.length === 0) return null;

    if (apkFiles.length === 1 && obbFiles.length === 0) {
      const stat = fs.statSync(apkFiles[0]);
      if (stat.size > maxBytes) {
        throw new FileTooLargeError(stat.size, maxBytes);
      }
      producedPath = apkFiles[0];
    } else {
      const outPath = path.join(workDir, `${packageId}.xapk`);
      const bundled = await bundleSplitArtifactsStreaming({
        apkFiles,
        obbFiles,
        packageId,
        appTitle,
        reportedVersion: params.reportedVersion,
        outPath,
      });
      producedPath = outPath;
      includesObbHint = bundled.includesObb;
      splitCountHint = bundled.splitCount;
    }
  }

  // Inspect actual archive ZIP contents via streaming yauzl
  const inspected = await inspectArchiveContents(producedPath);
  const actualExt = inspected.extension;
  const targetDiskPath = path.join(workDir, `${packageId}.${actualExt}`);

  if (path.resolve(producedPath) !== path.resolve(targetDiskPath)) {
    fs.renameSync(producedPath, targetDiskPath);
    producedPath = targetDiskPath;
  }

  // Delete any other leftover temporary files inside workDir so no duplicate copies stay on disk
  const resolvedTarget = path.resolve(targetDiskPath);
  for (const item of entries) {
    if (path.resolve(item) !== resolvedTarget) {
      try {
        if (fs.existsSync(item)) fs.rmSync(item, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }
  }

  const versionName =
    sanitizeVersionForFilename(inspected.versionName) ||
    sanitizeVersionForFilename(params.reportedVersion) ||
    null;

  const fileAppName = inspected.fileAppName || null;
  const finalFilename = buildDownloadFilename({
    appTitle: fileAppName || appTitle,
    packageId: inspected.filePackageName || packageId,
    versionName,
    extension: actualExt,
  });

  const finalStat = fs.statSync(producedPath);

  return {
    filePath: producedPath,
    filename: finalFilename,
    format: inspected.format,
    extension: actualExt,
    sizeBytes: finalStat.size,
    isValidZip: inspected.isValidZip,
    zipError: inspected.zipError,
    versionName,
    fileAppName,
    filePackageName: inspected.filePackageName,
    versionCode: inspected.versionCode,
    minSdk: inspected.minSdk,
    targetSdk: inspected.targetSdk,
    libArchs: inspected.libArchs,
    isSplitArchive: inspected.isXapk,
    includesObb: inspected.includesObb || includesObbHint,
    splitCount: Math.max(inspected.splitCount, splitCountHint),
  };
}

function readUtf8StringLength(buf: Buffer, pos: number): { len: number; bytesRead: number } {
  const first = buf[pos];
  if ((first & 0x80) === 0) {
    return { len: first, bytesRead: 1 };
  }
  const second = buf[pos + 1] ?? 0;
  return { len: ((first & 0x7f) << 8) | second, bytesRead: 2 };
}

function readUtf16StringLength(buf: Buffer, pos: number): { len: number; bytesRead: number } {
  const first = buf.readUInt16LE(pos);
  if ((first & 0x8000) === 0) {
    return { len: first, bytesRead: 2 };
  }
  const second = buf.readUInt16LE(pos + 2);
  return { len: ((first & 0x7fff) << 16) | second, bytesRead: 4 };
}

interface BinaryManifestFields {
  packageName: string | null;
  versionName: string | null;
  versionCode: string | null;
  minSdk: number | null;
  targetSdk: number | null;
  appLabel: string | null;
}

/**
 * Pure-Node Android Binary XML (AXML) parser reading only AndroidManifest.xml (KB-sized).
 */
export function extractManifestFieldsFromBinaryXml(xmlBuf: Buffer): BinaryManifestFields {
  const empty: BinaryManifestFields = {
    packageName: null,
    versionName: null,
    versionCode: null,
    minSdk: null,
    targetSdk: null,
    appLabel: null,
  };

  try {
    if (xmlBuf.length < 16) return empty;
    const rootType = xmlBuf.readUInt16LE(0);
    if (rootType !== 0x0003) return empty;
    const rootHeaderSize = xmlBuf.readUInt16LE(2);

    let offset = rootHeaderSize;
    const stringPool: string[] = [];
    const result: BinaryManifestFields = { ...empty };

    while (offset + 8 <= xmlBuf.length) {
      const chunkType = xmlBuf.readUInt16LE(offset);
      const headerSize = xmlBuf.readUInt16LE(offset + 2);
      const chunkSize = xmlBuf.readUInt32LE(offset + 4);
      if (chunkSize < 8 || offset + chunkSize > xmlBuf.length) break;

      if (chunkType === 0x0001 && headerSize >= 28) {
        const stringCount = xmlBuf.readUInt32LE(offset + 8);
        const flags = xmlBuf.readUInt32LE(offset + 16);
        const stringsStart = xmlBuf.readUInt32LE(offset + 20);
        const isUtf8 = (flags & 0x100) !== 0;
        const offsetsBase = offset + headerSize;
        const dataBase = offset + stringsStart;

        for (let i = 0; i < stringCount; i += 1) {
          const idxPos = offsetsBase + i * 4;
          if (idxPos + 4 > offset + chunkSize) break;
          const strRel = xmlBuf.readUInt32LE(idxPos);
          let strPos = dataBase + strRel;
          if (strPos >= offset + chunkSize) {
            stringPool.push('');
            continue;
          }

          if (isUtf8) {
            const cLen = readUtf8StringLength(xmlBuf, strPos);
            strPos += cLen.bytesRead;
            const bLen = readUtf8StringLength(xmlBuf, strPos);
            strPos += bLen.bytesRead;
            const end = Math.min(strPos + bLen.len, offset + chunkSize);
            stringPool.push(xmlBuf.subarray(strPos, end).toString('utf8'));
          } else {
            const cLen = readUtf16StringLength(xmlBuf, strPos);
            strPos += cLen.bytesRead;
            const end = Math.min(strPos + cLen.len * 2, offset + chunkSize);
            stringPool.push(xmlBuf.subarray(strPos, end).toString('utf16le'));
          }
        }
      } else if (chunkType === 0x0102 && offset + 36 <= xmlBuf.length) {
        const extBase = offset + 16;
        const nameIdx = xmlBuf.readInt32LE(extBase + 4);
        const attrStart = xmlBuf.readUInt16LE(extBase + 8);
        const attrSize = xmlBuf.readUInt16LE(extBase + 10);
        const attrCount = xmlBuf.readUInt16LE(extBase + 12);

        const elemName = nameIdx >= 0 && nameIdx < stringPool.length ? stringPool[nameIdx] : '';
        if (attrSize >= 20 && (elemName === 'manifest' || elemName === 'uses-sdk' || elemName === 'application')) {
          for (let i = 0; i < attrCount; i += 1) {
            const attrPos = extBase + attrStart + i * attrSize;
            if (attrPos + 20 > offset + chunkSize) break;
            const attrNameIdx = xmlBuf.readInt32LE(attrPos + 4);
            const rawValueIdx = xmlBuf.readInt32LE(attrPos + 8);
            const dataType = xmlBuf.readUInt8(attrPos + 15);
            const dataVal = xmlBuf.readInt32LE(attrPos + 16);

            const attrName =
              attrNameIdx >= 0 && attrNameIdx < stringPool.length ? stringPool[attrNameIdx] : '';

            const readStr = () => {
              if (rawValueIdx >= 0 && rawValueIdx < stringPool.length) {
                return stringPool[rawValueIdx] || null;
              }
              if (dataType === 0x03 && dataVal >= 0 && dataVal < stringPool.length) {
                return stringPool[dataVal] || null;
              }
              return null;
            };

            const readInt = () => {
              if (dataType === 0x10 || dataType === 0x11) {
                return dataVal;
              }
              const s = readStr();
              if (s && /^\d+$/.test(s)) return Number(s);
              return null;
            };

            if (elemName === 'manifest') {
              if (attrName === 'package') result.packageName = readStr();
              if (attrName === 'versionName') result.versionName = readStr();
              if (attrName === 'versionCode') {
                const vc = readInt();
                if (vc !== null) result.versionCode = String(vc);
              }
            } else if (elemName === 'uses-sdk') {
              if (attrName === 'minSdkVersion') result.minSdk = readInt();
              if (attrName === 'targetSdkVersion') result.targetSdk = readInt();
            } else if (elemName === 'application') {
              if (attrName === 'label') {
                const lbl = readStr();
                if (lbl && !lbl.startsWith('resourceId:') && !lbl.startsWith('@')) {
                  result.appLabel = lbl;
                }
              }
            }
          }
        }
      }

      offset += chunkSize;
    }

    return result;
  } catch {
    return empty;
  }
}

export function extractVersionFromBinaryManifest(xmlBuf: Buffer): string | null {
  return extractManifestFieldsFromBinaryXml(xmlBuf).versionName;
}

function toOptionalSdkInt(val: unknown): number | null {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 && n <= 60 ? n : null;
}

interface DiskZipScanResult {
  abis: Set<string>;
  hasRootManifest: boolean;
  manifestFields: BinaryManifestFields;
  manifestJsonBuf: Buffer | null;
  innerApkEntries: yauzl.Entry[];
  obbCount: number;
}

async function scanZipOnDisk(
  filePath: string,
  options: { extractManifest: boolean; extractManifestJson: boolean },
): Promise<DiskZipScanResult> {
  const zipfile = await openZipDisk(filePath);
  const abis = new Set<string>();
  const innerApkEntries: yauzl.Entry[] = [];
  let hasRootManifest = false;
  let obbCount = 0;
  let manifestJsonBuf: Buffer | null = null;
  let manifestFields: BinaryManifestFields = {
    packageName: null,
    versionName: null,
    versionCode: null,
    minSdk: null,
    targetSdk: null,
    appLabel: null,
  };

  try {
    await new Promise<void>((resolve, reject) => {
      zipfile.on('error', reject);
      zipfile.on('end', resolve);
      zipfile.on('entry', (entry: yauzl.Entry) => {
        const name = entry.fileName;
        if (name.endsWith('/')) {
          zipfile.readEntry();
          return;
        }

        const libMatch = name.match(/^lib\/([^/]+)\/.+$/);
        if (libMatch?.[1]) {
          abis.add(libMatch[1]);
        }

        const lower = name.toLowerCase();
        if (lower.endsWith('.apk')) {
          innerApkEntries.push(entry);
        } else if (lower.endsWith('.obb')) {
          obbCount += 1;
        }

        if (name === 'AndroidManifest.xml') {
          hasRootManifest = true;
          if (options.extractManifest) {
            readSmallEntryBuffer(zipfile, entry, 5 * 1024 * 1024)
              .then((buf) => {
                manifestFields = extractManifestFieldsFromBinaryXml(buf);
                zipfile.readEntry();
              })
              .catch(() => zipfile.readEntry());
            return;
          }
        } else if (lower === 'manifest.json' && options.extractManifestJson) {
          readSmallEntryBuffer(zipfile, entry, 2 * 1024 * 1024)
            .then((buf) => {
              manifestJsonBuf = buf;
              zipfile.readEntry();
            })
            .catch(() => zipfile.readEntry());
          return;
        }

        zipfile.readEntry();
      });

      zipfile.readEntry();
    });
  } finally {
    try {
      zipfile.close();
    } catch {
      // ignore already closed
    }
  }

  return {
    abis,
    hasRootManifest,
    manifestFields,
    manifestJsonBuf,
    innerApkEntries,
    obbCount,
  };
}

/**
 * Inspects a downloaded APK/XAPK archive strictly from disk via `yauzl` streams.
 * Extracts only `AndroidManifest.xml`, `manifest.json`, and `lib/` directory names.
 */
export async function inspectArchiveContents(filePath: string): Promise<ArchiveInspectionResult> {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) {
      const extLower = path.extname(filePath).toLowerCase();
      const isXapk = extLower === '.xapk' || extLower === '.apks';
      return {
        isValidZip: false,
        zipError: 'Zero-byte empty file',
        isXapk,
        extension: isXapk ? 'xapk' : 'apk',
        format: isXapk ? 'XAPK' : 'APK',
        splitCount: 1,
        includesObb: false,
        hasManifestJson: false,
        filePackageName: null,
        fileAppName: null,
        versionName: null,
        versionCode: null,
        minSdk: null,
        targetSdk: null,
        libArchs: [],
      };
    }

    const outerScan = await scanZipOnDisk(filePath, {
      extractManifest: true,
      extractManifestJson: true,
    });

    const hasManifestJson = Boolean(outerScan.manifestJsonBuf);
    const isXapk =
      (hasManifestJson && (outerScan.innerApkEntries.length >= 1 || outerScan.obbCount > 0)) ||
      (!outerScan.hasRootManifest && outerScan.innerApkEntries.length > 1);
    const extension: 'apk' | 'xapk' = isXapk ? 'xapk' : 'apk';
    const format: 'APK' | 'XAPK' | 'XAPK+OBB' = isXapk
      ? outerScan.obbCount > 0
        ? 'XAPK+OBB'
        : 'XAPK'
      : 'APK';

    const abis = new Set<string>(outerScan.abis);
    let filePackageName: string | null = outerScan.manifestFields.packageName;
    let fileAppName: string | null = outerScan.manifestFields.appLabel;
    let versionName: string | null =
      sanitizeVersionForFilename(outerScan.manifestFields.versionName) || null;
    let versionCode: string | null = outerScan.manifestFields.versionCode;
    let minSdk: number | null = outerScan.manifestFields.minSdk;
    let targetSdk: number | null = outerScan.manifestFields.targetSdk;

    if (outerScan.manifestJsonBuf) {
      try {
        const parsed = JSON.parse(outerScan.manifestJsonBuf.toString('utf8')) as {
          package_name?: unknown;
          packageName?: unknown;
          name?: unknown;
          version_name?: unknown;
          versionName?: unknown;
          version_code?: unknown;
          versionCode?: unknown;
          min_sdk_version?: unknown;
          target_sdk_version?: unknown;
        };

        const pkg =
          typeof parsed.package_name === 'string'
            ? parsed.package_name
            : typeof parsed.packageName === 'string'
              ? parsed.packageName
              : '';
        if (!filePackageName && pkg.trim()) filePackageName = pkg.trim();

        if (!fileAppName && typeof parsed.name === 'string' && parsed.name.trim()) {
          fileAppName = parsed.name.trim();
        }

        const ver =
          typeof parsed.version_name === 'string'
            ? parsed.version_name
            : typeof parsed.versionName === 'string'
              ? parsed.versionName
              : '';
        if (!versionName) versionName = sanitizeVersionForFilename(ver) || null;

        const vc = parsed.version_code ?? parsed.versionCode;
        if (!versionCode && vc !== undefined && vc !== null && String(vc).trim()) {
          versionCode = String(vc).trim();
        }

        minSdk = minSdk ?? toOptionalSdkInt(parsed.min_sdk_version);
        targetSdk = targetSdk ?? toOptionalSdkInt(parsed.target_sdk_version);
      } catch {
        // ignore invalid manifest.json
      }
    }

    // For XAPK without root AndroidManifest.xml, stream inner APKs one by one to disk and scan via yauzl
    if (!outerScan.hasRootManifest && outerScan.innerApkEntries.length > 0) {
      const tempDir = fs.mkdtempSync(path.join(getTmpBaseDir(), 'apkhub-yauzl-'));
      const baseNameCandidate =
        outerScan.innerApkEntries.find((e) => path.basename(e.fileName).toLowerCase() === 'base.apk')
          ?.fileName || outerScan.innerApkEntries[0].fileName;
      const targetInnerNames = new Set(outerScan.innerApkEntries.map((e) => e.fileName));

      let zipfile: yauzl.ZipFile | null = null;
      try {
        zipfile = await openZipDisk(filePath);
        await new Promise<void>((resolve, reject) => {
          zipfile!.on('error', reject);
          zipfile!.on('end', resolve);
          zipfile!.on('entry', (entry: yauzl.Entry) => {
            if (!targetInnerNames.has(entry.fileName)) {
              zipfile!.readEntry();
              return;
            }
            const tempApk = path.join(tempDir, 'inner.apk');
            const isBase = entry.fileName === baseNameCandidate;

            streamEntryToTempFile(zipfile!, entry, tempApk)
              .then(() =>
                scanZipOnDisk(tempApk, {
                  extractManifest: isBase,
                  extractManifestJson: false,
                }),
              )
              .then((innerScan) => {
                for (const abi of innerScan.abis) abis.add(abi);
                if (isBase) {
                  filePackageName = innerScan.manifestFields.packageName || filePackageName;
                  fileAppName = innerScan.manifestFields.appLabel || fileAppName;
                  versionName =
                    sanitizeVersionForFilename(innerScan.manifestFields.versionName) || versionName;
                  versionCode = innerScan.manifestFields.versionCode || versionCode;
                  minSdk = innerScan.manifestFields.minSdk ?? minSdk;
                  targetSdk = innerScan.manifestFields.targetSdk ?? targetSdk;
                }
              })
              .catch(() => {
                // ignore unreadable inner split
              })
              .finally(() => {
                try {
                  if (fs.existsSync(tempApk)) fs.unlinkSync(tempApk);
                } catch {
                  // ignore
                }
                zipfile!.readEntry();
              });
          });
          zipfile!.readEntry();
        });
      } finally {
        try {
          zipfile?.close();
        } catch {
          // ignore
        }
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }

    return {
      isValidZip: true,
      isXapk,
      extension,
      format,
      splitCount: isXapk ? Math.max(outerScan.innerApkEntries.length, 1) : 1,
      includesObb: outerScan.obbCount > 0,
      hasManifestJson,
      filePackageName,
      fileAppName,
      versionName,
      versionCode,
      minSdk,
      targetSdk,
      libArchs: Array.from(abis).sort(),
    };
  } catch (err) {
    const extLower = path.extname(filePath).toLowerCase();
    const isXapk = extLower === '.xapk' || extLower === '.apks';
    return {
      isValidZip: false,
      zipError: err instanceof Error ? err.message : String(err),
      isXapk,
      extension: isXapk ? 'xapk' : 'apk',
      format: isXapk ? 'XAPK' : 'APK',
      splitCount: 1,
      includesObb: false,
      hasManifestJson: false,
      filePackageName: null,
      fileAppName: null,
      versionName: null,
      versionCode: null,
      minSdk: null,
      targetSdk: null,
      libArchs: [],
    };
  }
}

export function buildFileAnalysisMetadata(params: {
  inspected: ArchiveInspectionResult;
  expectedPackageId: string;
  expectedArch: ArchType;
}): FileAnalysisMetadata {
  const { inspected, expectedPackageId, expectedArch } = params;
  const packageMatched = Boolean(
    inspected.filePackageName &&
      inspected.filePackageName.toLowerCase() === expectedPackageId.toLowerCase(),
  );
  const archMatched =
    inspected.libArchs.length === 0 || inspected.libArchs.includes(expectedArch);

  return {
    filePackageName: inspected.filePackageName,
    fileAppName: inspected.fileAppName,
    versionName: inspected.versionName,
    versionCode: inspected.versionCode,
    minSdk: inspected.minSdk,
    targetSdk: inspected.targetSdk,
    libArchs: inspected.libArchs,
    packageMatched,
    archMatched,
  };
}

/**
 * Formats an RFC 5987 Content-Disposition header supporting Arabic UTF-8 filenames + ASCII fallback.
 */
export function buildContentDisposition(filename: string): string {
  const safeUtf8 = filename.replace(/[\r\n"/\\:*?<>|\x00-\x1f]/g, '_').trim() || 'APKHub_App.apk';
  const dotIdx = safeUtf8.lastIndexOf('.');
  const ext = dotIdx > 0 ? safeUtf8.slice(dotIdx) : '.apk';
  const base = dotIdx > 0 ? safeUtf8.slice(0, dotIdx) : safeUtf8;

  let asciiBase = base
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!asciiBase || /^v[0-9._-]+_APKHub$/i.test(asciiBase) || /^APKHub$/i.test(asciiBase)) {
    asciiBase = asciiBase ? `App_${asciiBase}` : 'App_APKHub';
  }

  const asciiFallback = `${asciiBase}${ext}`;
  const encodedUtf8 = encodeURIComponent(safeUtf8).replace(
    /['()*!]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

const ARM_ABIS = new Set(['arm64-v8a', 'armeabi-v7a', 'armeabi']);

export function evaluateAbisAgainstRequest(
  foundAbis: string[],
  requestedArch: ArchType,
): Omit<ArchEvaluationResult, 'isValidZip'> {
  if (foundAbis.length === 0) {
    return {
      foundAbis: [],
      noNativeLib: true,
      exactMatch: true,
      hasAnyArm: true,
      acceptable: true,
      archWarningAr: null,
      archWarningEn: null,
    };
  }

  const sorted = [...foundAbis].sort();
  const exactMatch =
    sorted.includes(requestedArch) ||
    (requestedArch === 'armeabi-v7a' && sorted.includes('armeabi'));
  const hasAnyArm = sorted.some((abi) => ARM_ABIS.has(abi));

  if (!hasAnyArm) {
    return {
      foundAbis: sorted,
      noNativeLib: false,
      exactMatch: false,
      hasAnyArm: false,
      acceptable: false,
      archWarningAr: null,
      archWarningEn: null,
      reason: `No ARM architecture in lib/: requested ${requestedArch}, found [${sorted.join(', ')}]`,
    };
  }

  if (exactMatch) {
    return {
      foundAbis: sorted,
      noNativeLib: false,
      exactMatch: true,
      hasAnyArm: true,
      acceptable: true,
      archWarningAr: null,
      archWarningEn: null,
    };
  }

  const isArm64OnlyForArmv7 =
    requestedArch === 'armeabi-v7a' && sorted.includes('arm64-v8a');

  return {
    foundAbis: sorted,
    noNativeLib: false,
    exactMatch: false,
    hasAnyArm: true,
    acceptable: true,
    archWarningAr: isArm64OnlyForArmv7
      ? `يعمل على أجهزة 64 بت فقط — المعمارية في الملف: ${sorted.join(', ')}`
      : `المعمارية في الملف: ${sorted.join(', ')}`,
    archWarningEn: isArm64OnlyForArmv7
      ? `Works on 64-bit devices only — File architecture: ${sorted.join(', ')}`
      : `File architecture: ${sorted.join(', ')}`,
  };
}

/**
 * Evaluates archive validity and lib/ ABIs via streaming `yauzl` without loading archives into RAM.
 * Rejects ONLY corrupt/unreadable ZIPs or archives containing ZERO ARM architectures when `lib/` exists.
 */
export async function evaluateArchiveArchitecture(
  filePath: string,
  requestedArch: ArchType,
): Promise<ArchEvaluationResult> {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) {
      return {
        isValidZip: false,
        foundAbis: [],
        noNativeLib: false,
        exactMatch: false,
        hasAnyArm: false,
        acceptable: false,
        archWarningAr: null,
        archWarningEn: null,
        reason: 'Zero-byte empty file',
      };
    }

    const outerScan = await scanZipOnDisk(filePath, {
      extractManifest: false,
      extractManifestJson: false,
    });
    const foundAbis = new Set<string>(outerScan.abis);

    if (!outerScan.hasRootManifest && outerScan.innerApkEntries.length > 0) {
      const tempDir = fs.mkdtempSync(path.join(getTmpBaseDir(), 'apkhub-abi-'));
      const targetNames = new Set(outerScan.innerApkEntries.map((e) => e.fileName));
      let zipfile: yauzl.ZipFile | null = null;
      try {
        zipfile = await openZipDisk(filePath);
        await new Promise<void>((resolve, reject) => {
          zipfile!.on('error', reject);
          zipfile!.on('end', resolve);
          zipfile!.on('entry', (entry: yauzl.Entry) => {
            if (!targetNames.has(entry.fileName)) {
              zipfile!.readEntry();
              return;
            }
            const tempApk = path.join(tempDir, 'split.apk');
            streamEntryToTempFile(zipfile!, entry, tempApk)
              .then(() =>
                scanZipOnDisk(tempApk, {
                  extractManifest: false,
                  extractManifestJson: false,
                }),
              )
              .then((inner) => {
                for (const abi of inner.abis) foundAbis.add(abi);
              })
              .catch(() => {
                // ignore unreadable split
              })
              .finally(() => {
                try {
                  if (fs.existsSync(tempApk)) fs.unlinkSync(tempApk);
                } catch {
                  // ignore
                }
                zipfile!.readEntry();
              });
          });
          zipfile!.readEntry();
        });
      } finally {
        try {
          zipfile?.close();
        } catch {
          // ignore
        }
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }

    const evaluated = evaluateAbisAgainstRequest(Array.from(foundAbis), requestedArch);
    return {
      isValidZip: true,
      ...evaluated,
    };
  } catch (err) {
    return {
      isValidZip: false,
      foundAbis: [],
      noNativeLib: false,
      exactMatch: false,
      hasAnyArm: false,
      acceptable: false,
      archWarningAr: null,
      archWarningEn: null,
      reason: `Invalid or unreadable ZIP/APK archive: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function verifyArchiveArchitecture(
  filePath: string,
  requestedArch: ArchType,
): Promise<ArchVerificationResult> {
  const evalRes = await evaluateArchiveArchitecture(filePath, requestedArch);
  return {
    valid: evalRes.acceptable,
    foundAbis: evalRes.foundAbis,
    noNativeLib: evalRes.noNativeLib,
    exactMatch: evalRes.exactMatch,
    hasAnyArm: evalRes.hasAnyArm,
    archWarningAr: evalRes.archWarningAr,
    archWarningEn: evalRes.archWarningEn,
    reason: evalRes.reason,
  };
}

function readDerElement(buf: Buffer, offset: number): {
  tag: number;
  headerLen: number;
  contentLen: number;
  totalLen: number;
} | null {
  if (offset + 2 > buf.length) return null;
  const tag = buf[offset];
  const lenByte = buf[offset + 1];
  let contentLen = 0;
  let headerLen = 2;

  if ((lenByte & 0x80) === 0) {
    contentLen = lenByte;
  } else {
    const numOctets = lenByte & 0x7f;
    if (numOctets === 0 || numOctets > 4 || offset + 2 + numOctets > buf.length) {
      return null;
    }
    for (let i = 0; i < numOctets; i += 1) {
      contentLen = (contentLen << 8) | buf[offset + 2 + i];
    }
    headerLen = 2 + numOctets;
  }

  const totalLen = headerLen + contentLen;
  if (offset + totalLen > buf.length) return null;
  return { tag, headerLen, contentLen, totalLen };
}

function extractCertFingerprintFromDerContainer(buf: Buffer, depth = 0): string | null {
  if (depth > 8) return null;
  let offset = 0;
  while (offset < buf.length) {
    const el = readDerElement(buf, offset);
    if (!el || el.totalLen <= 0) break;

    const slice = buf.subarray(offset, offset + el.totalLen);
    if (el.tag === 0x30 && depth >= 2) {
      try {
        const cert = new crypto.X509Certificate(slice);
        if (cert.fingerprint256) {
          return cert.fingerprint256;
        }
      } catch {
        // Walk deeper
      }
    }

    const isConstructed = (el.tag & 0x20) !== 0;
    if (isConstructed && el.contentLen > 0) {
      const inner = buf.subarray(offset + el.headerLen, offset + el.totalLen);
      const found = extractCertFingerprintFromDerContainer(inner, depth + 1);
      if (found) return found;
    }

    offset += el.totalLen;
  }
  return null;
}

function parseApkSigningBlockPairs(blockBuf: Buffer, magicPosInBuf: number): string | null {
  try {
    const sizeOfBlockBottom = Number(blockBuf.readBigUInt64LE(magicPosInBuf - 8));
    const blockStart = magicPosInBuf + 16 - sizeOfBlockBottom - 8;
    if (blockStart < 0 || blockStart + 16 >= magicPosInBuf) return null;
    const sizeOfBlockTop = Number(blockBuf.readBigUInt64LE(blockStart));
    if (sizeOfBlockTop !== sizeOfBlockBottom) return null;

    let pos = blockStart + 8;
    const pairsEnd = magicPosInBuf - 8;
    while (pos + 12 <= pairsEnd) {
      const pairLen = Number(blockBuf.readBigUInt64LE(pos));
      pos += 8;
      if (pairLen < 4 || pos + pairLen > pairsEnd) break;

      const id = blockBuf.readUInt32LE(pos);
      if (id === 0x7109871a || id === 0xf05368c0) {
        const val = blockBuf.subarray(pos + 4, pos + pairLen);
        if (val.length < 16) continue;
        let p = 4;
        const signerLen = val.readUInt32LE(p);
        p += 4;
        if (p + signerLen > val.length) continue;

        const signedDataLen = val.readUInt32LE(p);
        p += 4;
        if (p + signedDataLen > val.length) continue;

        const digestsLen = val.readUInt32LE(p);
        p += 4 + digestsLen;
        if (p + 8 > val.length) continue;

        const certsLen = val.readUInt32LE(p);
        p += 4;
        if (certsLen <= 4 || p + certsLen > val.length) continue;

        const firstCertLen = val.readUInt32LE(p);
        p += 4;
        if (firstCertLen <= 0 || p + firstCertLen > val.length) continue;

        const certDer = val.subarray(p, p + firstCertLen);
        try {
          const x509 = new crypto.X509Certificate(certDer);
          return x509.fingerprint256;
        } catch {
          return crypto
            .createHash('sha256')
            .update(certDer)
            .digest('hex')
            .toUpperCase()
            .replace(/(.{2})(?=.)/g, '$1:');
        }
      }

      pos += pairLen;
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Reads ONLY the ZIP EOCD tail and the small APK Signing Block v2/v3 via random-access file reads
 * without ever reading the whole APK into memory.
 */
async function extractCertSha256FromDiskSigBlock(apkPath: string): Promise<string | null> {
  const fh = await fs.promises.open(apkPath, 'r');
  try {
    const stat = await fh.stat();
    const fileSize = stat.size;
    if (fileSize < 48) return null;

    const tailLen = Math.min(fileSize, 65557);
    const tailStart = fileSize - tailLen;
    const tailBuf = Buffer.allocUnsafe(tailLen);
    await fh.read(tailBuf, 0, tailLen, tailStart);

    // Search backwards for ZIP EOCD signature 0x06054b50
    let cdOffset = -1;
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tailBuf.readUInt32LE(i) === 0x06054b50) {
        cdOffset = tailBuf.readUInt32LE(i + 16);
        break;
      }
    }
    if (cdOffset < 32 || cdOffset > fileSize) return null;

    const footerBuf = Buffer.allocUnsafe(24);
    await fh.read(footerBuf, 0, 24, cdOffset - 24);
    if (!footerBuf.subarray(8, 24).equals(Buffer.from('APK Sig Block 42', 'ascii'))) {
      return null;
    }

    const sizeOfBlock = Number(footerBuf.readBigUInt64LE(0));
    if (!Number.isFinite(sizeOfBlock) || sizeOfBlock < 24 || sizeOfBlock > 2 * 1024 * 1024) {
      return null;
    }

    const totalBlockLen = sizeOfBlock + 8;
    const blockStart = cdOffset - totalBlockLen;
    if (blockStart < 0) return null;

    const blockBuf = Buffer.allocUnsafe(totalBlockLen);
    await fh.read(blockBuf, 0, totalBlockLen, blockStart);
    return parseApkSigningBlockPairs(blockBuf, totalBlockLen - 16);
  } catch {
    return null;
  } finally {
    await fh.close();
  }
}

async function extractV1CertViaYauzl(apkPath: string): Promise<string | null> {
  const zipfile = await openZipDisk(apkPath);
  try {
    return await new Promise<string | null>((resolve, reject) => {
      let resolved = false;
      zipfile.on('error', reject);
      zipfile.on('end', () => {
        if (!resolved) resolve(null);
      });
      zipfile.on('entry', (entry: yauzl.Entry) => {
        if (resolved) return;
        if (/^META-INF\/[^/]+\.(RSA|EC|DSA)$/i.test(entry.fileName)) {
          readSmallEntryBuffer(zipfile, entry, 512 * 1024)
            .then((pkcs7Buf) => {
              const fp = extractCertFingerprintFromDerContainer(pkcs7Buf);
              if (fp) {
                resolved = true;
                resolve(fp);
              } else {
                zipfile.readEntry();
              }
            })
            .catch(() => zipfile.readEntry());
          return;
        }
        zipfile.readEntry();
      });
      zipfile.readEntry();
    });
  } catch {
    return null;
  } finally {
    try {
      zipfile.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Extracts APK signing certificate SHA-256 fingerprint strictly from disk streams / random-access tail reads.
 */
export async function extractApkSigningCertSha256(filePath: string): Promise<string | null> {
  try {
    const outerScan = await scanZipOnDisk(filePath, {
      extractManifest: false,
      extractManifestJson: false,
    });

    if (outerScan.hasRootManifest) {
      const v2v3 = await extractCertSha256FromDiskSigBlock(filePath);
      if (v2v3) return v2v3;
      return await extractV1CertViaYauzl(filePath);
    }

    if (outerScan.innerApkEntries.length === 0) return null;
    const baseEntryName =
      outerScan.innerApkEntries.find((e) => path.basename(e.fileName).toLowerCase() === 'base.apk')
        ?.fileName || outerScan.innerApkEntries[0].fileName;

    const tempDir = fs.mkdtempSync(path.join(getTmpBaseDir(), 'apkhub-cert-'));
    const tempApk = path.join(tempDir, 'base.apk');
    const zipfile = await openZipDisk(filePath);

    try {
      const extracted = await new Promise<boolean>((resolve, reject) => {
        let done = false;
        zipfile.on('error', reject);
        zipfile.on('end', () => {
          if (!done) resolve(false);
        });
        zipfile.on('entry', (entry: yauzl.Entry) => {
          if (done) return;
          if (entry.fileName === baseEntryName) {
            streamEntryToTempFile(zipfile, entry, tempApk)
              .then(() => {
                done = true;
                resolve(true);
              })
              .catch(() => resolve(false));
            return;
          }
          zipfile.readEntry();
        });
        zipfile.readEntry();
      });

      if (!extracted || !fs.existsSync(tempApk)) return null;
      const v2v3 = await extractCertSha256FromDiskSigBlock(tempApk);
      if (v2v3) return v2v3;
      return await extractV1CertViaYauzl(tempApk);
    } finally {
      try {
        zipfile.close();
      } catch {
        // ignore
      }
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  } catch {
    return null;
  }
}

export function summarizeSingleLineError(raw: string): string {
  const cleaned = raw.replace(/\r/g, '').trim();
  if (!cleaned) return 'Unknown error';
  const lines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const isTraceback = lines.some((l) => l.startsWith('Traceback (most recent call last):'));
  let summary = isTraceback
    ? lines[lines.length - 1]
    : lines.find((l) => !l.startsWith('Command failed:')) || lines[lines.length - 1];

  if (summary.length > 220) {
    summary = `${summary.slice(0, 217)}...`;
  }
  return summary;
}

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (item.isFile()) {
      results.push(full);
    }
  }
  return results;
}
