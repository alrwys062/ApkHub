import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import AdmZip from 'adm-zip';
import JSZip from 'jszip';
import type { ArchType, FileAnalysisMetadata } from '../../shared/types.ts';
import { buildDownloadFilename, sanitizeVersionForFilename } from '../../shared/filename.ts';

const require = createRequire(import.meta.url);
const AppInfoParser = require('app-info-parser') as new (file: string) => {
  parse(): Promise<{
    package?: string;
    versionName?: string;
    versionCode?: number | string;
    usesSdk?: {
      minSdkVersion?: number | string;
      targetSdkVersion?: number | string;
    };
    application?: {
      label?: string | string[];
    };
  }>;
};

export interface BundledOutput {
  filePath: string;
  filename: string;
  format: string;
  extension: 'apk' | 'xapk';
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

export interface ArchVerificationResult {
  valid: boolean;
  foundAbis: string[];
  noNativeLib: boolean;
  reason?: string;
}

/**
 * Inspects files produced by a provider in `workDir`.
 * Uses lightweight central-directory inspection (`adm-zip` + `app-info-parser`) to determine
 * actual format (`.apk` vs `.xapk`), extract `package`, `versionName`, `versionCode`, `minSdk`,
 * `targetSdk`, app label, and `lib/` architectures, and builds the standardized APKHub filename.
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

  const xapkFile = entries.find(
    (f) => f.toLowerCase().endsWith('.xapk') || f.toLowerCase().endsWith('.apks'),
  );
  if (xapkFile) {
    producedPath = xapkFile;
  } else {
    const apkFiles = entries.filter((f) => f.toLowerCase().endsWith('.apk'));
    const obbFiles = entries.filter((f) => f.toLowerCase().endsWith('.obb'));

    if (apkFiles.length === 0) return null;

    if (apkFiles.length === 1 && obbFiles.length === 0) {
      producedPath = apkFiles[0];
    } else {
      // Bundle Split APKs and/or OBB files into a single standard .xapk archive
      const zip = new JSZip();
      const splitManifest: Array<{ file: string; id: string }> = [];

      for (let i = 0; i < apkFiles.length; i += 1) {
        const apkPath = apkFiles[i];
        const baseName = path.basename(apkPath);
        const data = fs.readFileSync(apkPath);
        zip.file(baseName, data);
        splitManifest.push({
          file: baseName,
          id: i === 0 ? 'base' : baseName.replace(/\.apk$/i, ''),
        });
      }

      const expansions: Array<{ file: string; install_location: string; install_path: string }> = [];
      for (const obbPath of obbFiles) {
        const baseName = path.basename(obbPath);
        const installPath = `Android/obb/${packageId}/${baseName}`;
        zip.file(installPath, fs.readFileSync(obbPath));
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
      const cleanReported = sanitizeVersionForFilename(params.reportedVersion);
      if (cleanReported) {
        manifest.version_name = cleanReported;
      }

      zip.file('manifest.json', JSON.stringify(manifest, null, 2));

      const outPath = path.join(workDir, `${packageId}.xapk`);
      const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
      fs.writeFileSync(outPath, buffer);
      producedPath = outPath;
      includesObbHint = obbFiles.length > 0;
      splitCountHint = apkFiles.length;
    }
  }

  // Always inspect actual archive ZIP contents using AdmZip + app-info-parser
  const inspected = await inspectArchiveContents(producedPath);
  const actualExt = inspected.extension;
  const targetDiskPath = path.join(workDir, `${packageId}.${actualExt}`);

  if (path.resolve(producedPath) !== path.resolve(targetDiskPath)) {
    fs.copyFileSync(producedPath, targetDiskPath);
    producedPath = targetDiskPath;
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

  return {
    filePath: producedPath,
    filename: finalFilename,
    format: inspected.format,
    extension: actualExt,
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
 * Pure-Node Android Binary XML (AXML) parser fallback when resources.arsc is absent or app-info-parser cannot parse.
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

function normalizeParsedAppLabel(label: unknown): string | null {
  const candidate = Array.isArray(label) ? label.find((v) => typeof v === 'string' && v.trim()) : label;
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed || /^resourceId:/i.test(trimmed) || /^@\d+/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function toOptionalSdkInt(val: unknown): number | null {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 && n <= 60 ? n : null;
}

async function parseSingleApkWithAppInfoParser(
  apkPath: string,
  zipForFallback?: AdmZip,
): Promise<BinaryManifestFields> {
  const fields: BinaryManifestFields = {
    packageName: null,
    versionName: null,
    versionCode: null,
    minSdk: null,
    targetSdk: null,
    appLabel: null,
  };

  try {
    const parser = new AppInfoParser(apkPath);
    const parsed = await parser.parse();
    if (typeof parsed.package === 'string' && parsed.package.trim()) {
      fields.packageName = parsed.package.trim();
    }
    if (typeof parsed.versionName === 'string' && parsed.versionName.trim()) {
      fields.versionName = parsed.versionName.trim();
    }
    if (parsed.versionCode !== undefined && parsed.versionCode !== null) {
      const vc = String(parsed.versionCode).trim();
      if (vc) fields.versionCode = vc;
    }
    if (parsed.usesSdk) {
      fields.minSdk = toOptionalSdkInt(parsed.usesSdk.minSdkVersion);
      fields.targetSdk = toOptionalSdkInt(parsed.usesSdk.targetSdkVersion);
    }
    fields.appLabel = normalizeParsedAppLabel(parsed.application?.label);
  } catch {
    // Fallback below via binary AXML parser
  }

  if (
    zipForFallback &&
    (!fields.packageName ||
      !fields.versionName ||
      !fields.versionCode ||
      fields.minSdk === null ||
      fields.targetSdk === null ||
      !fields.appLabel)
  ) {
    const manifestEntry = zipForFallback.getEntry('AndroidManifest.xml');
    if (manifestEntry && !manifestEntry.isDirectory) {
      const xmlBuf = manifestEntry.getData();
      const axml = extractManifestFieldsFromBinaryXml(xmlBuf);
      fields.packageName = fields.packageName || axml.packageName;
      fields.versionName = fields.versionName || axml.versionName;
      fields.versionCode = fields.versionCode || axml.versionCode;
      fields.minSdk = fields.minSdk ?? axml.minSdk;
      fields.targetSdk = fields.targetSdk ?? axml.targetSdk;
      fields.appLabel = fields.appLabel || axml.appLabel;
    }
  }

  return fields;
}

function collectAbisFromAdmZip(zip: AdmZip, abis: Set<string>): void {
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const match = entry.entryName.match(/^lib\/([^/]+)\/.+$/);
    if (match?.[1]) {
      abis.add(match[1]);
    }
  }
}

/**
 * Inspects a downloaded APK/XAPK archive using `adm-zip` (central directory only) and `app-info-parser`.
 * Extracts package name, versionName, versionCode, minSdk, targetSdk, app name, lib/ ABIs, and XAPK status.
 */
export async function inspectArchiveContents(filePath: string): Promise<ArchiveInspectionResult> {
  try {
    const zip = new AdmZip(filePath);
    const entries = zip.getEntries().filter((e) => !e.isDirectory);

    const manifestJsonEntry = entries.find((e) => e.entryName.toLowerCase() === 'manifest.json');
    const innerApks = entries.filter((e) => e.entryName.toLowerCase().endsWith('.apk'));
    const obbFiles = entries.filter((e) => e.entryName.toLowerCase().endsWith('.obb'));

    const hasManifestJson = Boolean(manifestJsonEntry);
    const isXapk = hasManifestJson && (innerApks.length > 1 || obbFiles.length > 0);
    const extension: 'apk' | 'xapk' = isXapk ? 'xapk' : 'apk';
    const format: 'APK' | 'XAPK' | 'XAPK+OBB' = isXapk
      ? obbFiles.length > 0
        ? 'XAPK+OBB'
        : 'XAPK'
      : 'APK';

    const abis = new Set<string>();
    collectAbisFromAdmZip(zip, abis);

    let filePackageName: string | null = null;
    let fileAppName: string | null = null;
    let versionName: string | null = null;
    let versionCode: string | null = null;
    let minSdk: number | null = null;
    let targetSdk: number | null = null;

    if (manifestJsonEntry) {
      try {
        const rawJson = manifestJsonEntry.getData().toString('utf8');
        const parsed = JSON.parse(rawJson) as {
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
        if (pkg.trim()) filePackageName = pkg.trim();

        if (typeof parsed.name === 'string' && parsed.name.trim()) {
          fileAppName = parsed.name.trim();
        }

        const ver =
          typeof parsed.version_name === 'string'
            ? parsed.version_name
            : typeof parsed.versionName === 'string'
              ? parsed.versionName
              : '';
        versionName = sanitizeVersionForFilename(ver) || null;

        const vc = parsed.version_code ?? parsed.versionCode;
        if (vc !== undefined && vc !== null && String(vc).trim()) {
          versionCode = String(vc).trim();
        }

        minSdk = toOptionalSdkInt(parsed.min_sdk_version);
        targetSdk = toOptionalSdkInt(parsed.target_sdk_version);
      } catch {
        // ignore invalid manifest.json
      }
    }

    const hasRootManifest = Boolean(zip.getEntry('AndroidManifest.xml'));
    if (hasRootManifest) {
      const apkFields = await parseSingleApkWithAppInfoParser(filePath, zip);
      filePackageName = apkFields.packageName || filePackageName;
      fileAppName = apkFields.appLabel || fileAppName;
      versionName = sanitizeVersionForFilename(apkFields.versionName) || versionName;
      versionCode = apkFields.versionCode || versionCode;
      minSdk = apkFields.minSdk ?? minSdk;
      targetSdk = apkFields.targetSdk ?? targetSdk;
    } else if (innerApks.length > 0) {
      // Inspect inner APKs cleanly via temp files (only extract base.apk for manifest + scan split APKs for lib/)
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apkhub-inspect-'));
      try {
        const baseEntry =
          innerApks.find((e) => path.basename(e.entryName).toLowerCase() === 'base.apk') ||
          innerApks[0];

        for (const inner of innerApks) {
          try {
            const innerBuf = inner.getData();
            const innerZip = new AdmZip(innerBuf);
            collectAbisFromAdmZip(innerZip, abis);

            if (inner.entryName === baseEntry.entryName) {
              const tempBaseApk = path.join(tempDir, 'base.apk');
              fs.writeFileSync(tempBaseApk, innerBuf);
              const apkFields = await parseSingleApkWithAppInfoParser(tempBaseApk, innerZip);
              filePackageName = apkFields.packageName || filePackageName;
              fileAppName = apkFields.appLabel || fileAppName;
              versionName = sanitizeVersionForFilename(apkFields.versionName) || versionName;
              versionCode = apkFields.versionCode || versionCode;
              minSdk = apkFields.minSdk ?? minSdk;
              targetSdk = apkFields.targetSdk ?? targetSdk;
            }
          } catch {
            // ignore corrupted inner split
          }
        }
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }

    return {
      isXapk,
      extension,
      format,
      splitCount: isXapk ? Math.max(innerApks.length, 1) : 1,
      includesObb: obbFiles.length > 0,
      hasManifestJson,
      filePackageName,
      fileAppName,
      versionName,
      versionCode,
      minSdk,
      targetSdk,
      libArchs: Array.from(abis).sort(),
    };
  } catch {
    const extLower = path.extname(filePath).toLowerCase();
    const isXapk = extLower === '.xapk' || extLower === '.apks';
    return {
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

/**
 * Verifies that an APK or bundled XAPK/APKS archive contains native libraries for `requestedArch`
 * inside `lib/`, OR has no `lib/` directory at all (pure Java/Kotlin app without native code).
 * Uses `adm-zip` central-directory scanning to avoid decompressing heavy `.so`/`.dex` payloads.
 */
export async function verifyArchiveArchitecture(
  filePath: string,
  requestedArch: ArchType,
): Promise<ArchVerificationResult> {
  try {
    const zip = new AdmZip(filePath);
    const foundAbis = new Set<string>();
    collectAbisFromAdmZip(zip, foundAbis);

    const innerApkEntries = zip
      .getEntries()
      .filter((e) => !e.isDirectory && e.entryName.toLowerCase().endsWith('.apk'));

    for (const innerEntry of innerApkEntries) {
      try {
        const innerZip = new AdmZip(innerEntry.getData());
        collectAbisFromAdmZip(innerZip, foundAbis);
      } catch {
        // Ignore unreadable inner entry
      }
    }

    if (foundAbis.size === 0) {
      return {
        valid: true,
        foundAbis: [],
        noNativeLib: true,
      };
    }

    const abiList = Array.from(foundAbis).sort();
    if (foundAbis.has(requestedArch)) {
      return {
        valid: true,
        foundAbis: abiList,
        noNativeLib: false,
      };
    }

    return {
      valid: false,
      foundAbis: abiList,
      noNativeLib: false,
      reason: `Architecture mismatch in lib/: requested ${requestedArch}, found [${abiList.join(', ')}]`,
    };
  } catch (err) {
    return {
      valid: false,
      foundAbis: [],
      noNativeLib: false,
      reason: `Invalid or unreadable ZIP/APK archive: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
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
        // Not a standalone X.509 certificate, continue walking inside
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

function extractCertSha256FromApkSigBlock(apkBuf: Buffer): string | null {
  const magic = Buffer.from('APK Sig Block 42', 'ascii');
  const magicIdx = apkBuf.lastIndexOf(magic);
  if (magicIdx < 16) return null;

  try {
    const sizeOfBlockBottom = Number(apkBuf.readBigUInt64LE(magicIdx - 8));
    const blockStart = magicIdx + 16 - sizeOfBlockBottom - 8;
    if (blockStart < 0 || blockStart + 16 >= magicIdx) return null;
    const sizeOfBlockTop = Number(apkBuf.readBigUInt64LE(blockStart));
    if (sizeOfBlockTop !== sizeOfBlockBottom) return null;

    let pos = blockStart + 8;
    const pairsEnd = magicIdx - 8;
    while (pos + 12 <= pairsEnd) {
      const pairLen = Number(apkBuf.readBigUInt64LE(pos));
      pos += 8;
      if (pairLen < 4 || pos + pairLen > pairsEnd) break;

      const id = apkBuf.readUInt32LE(pos);
      if (id === 0x7109871a || id === 0xf05368c0) {
        const val = apkBuf.subarray(pos + 4, pos + pairLen);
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
 * Extracts the APK signing certificate SHA-256 fingerprint (v2/v3 APK Signing Block or v1 META-INF/*.RSA|EC|DSA).
 * For bundled XAPK/APKS archives, inspects the base APK (or first inner APK).
 */
export async function extractApkSigningCertSha256(filePath: string): Promise<string | null> {
  try {
    const outerZip = new AdmZip(filePath);
    const hasRootManifest = Boolean(outerZip.getEntry('AndroidManifest.xml'));

    let apkBuf: Buffer;
    let apkZip = outerZip;

    if (hasRootManifest) {
      apkBuf = fs.readFileSync(filePath);
    } else {
      const innerApks = outerZip
        .getEntries()
        .filter((e) => !e.isDirectory && e.entryName.toLowerCase().endsWith('.apk'));
      const baseEntry =
        innerApks.find((e) => path.basename(e.entryName).toLowerCase() === 'base.apk') ||
        innerApks[0];
      if (!baseEntry) return null;
      apkBuf = baseEntry.getData();
      apkZip = new AdmZip(apkBuf);
    }

    // 1. Try APK Signature Scheme v2 / v3
    const v2v3 = extractCertSha256FromApkSigBlock(apkBuf);
    if (v2v3) return v2v3;

    // 2. Fallback to v1 JAR signature block (META-INF/*.RSA|EC|DSA)
    const sigEntry = apkZip
      .getEntries()
      .find((e) => !e.isDirectory && /^META-INF\/[^/]+\.(RSA|EC|DSA)$/i.test(e.entryName));
    if (sigEntry) {
      const pkcs7Buf = sigEntry.getData();
      const v1 = extractCertFingerprintFromDerContainer(pkcs7Buf);
      if (v1) return v1;
    }

    return null;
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
