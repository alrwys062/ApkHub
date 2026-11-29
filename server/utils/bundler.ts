import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import JSZip from 'jszip';
import type { ArchType } from '../../shared/types.ts';
import { buildDownloadFilename, sanitizeVersionForFilename } from '../../shared/filename.ts';

export interface BundledOutput {
  filePath: string;
  filename: string;
  format: string;
  extension: 'apk' | 'xapk';
  versionName: string | null;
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
  versionName: string | null;
}

export interface ArchVerificationResult {
  valid: boolean;
  foundAbis: string[];
  noNativeLib: boolean;
  reason?: string;
}

/**
 * Inspects files produced by a provider in `workDir`.
 * - If a single `.apk` exists (and no OBBs), returns it directly.
 * - If a `.xapk` or `.apks` already exists, returns it directly.
 * - If multiple `.apk` splits or `.obb` files exist, bundles them cleanly into a standard `.xapk`
 *   archive with `manifest.json` so Split APKs and game OBBs ship as a single downloadable file.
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

  const xapkFile = entries.find((f) => f.toLowerCase().endsWith('.xapk') || f.toLowerCase().endsWith('.apks'));
  if (xapkFile) {
    producedPath = xapkFile;
  } else {
    const apkFiles = entries.filter((f) => f.toLowerCase().endsWith('.apk'));
    const obbFiles = entries.filter((f) => f.toLowerCase().endsWith('.obb'));

    if (apkFiles.length === 0) return null;

    if (apkFiles.length === 1 && obbFiles.length === 0 && params.preferredFormat === 'apk') {
      producedPath = apkFiles[0];
    } else if (apkFiles.length === 1 && obbFiles.length === 0 && params.preferredFormat === 'xapk') {
      // Even when user preferred xapk, inspect first: a single standalone APK stays .apk unless it already is an XAPK zip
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

  // Always inspect actual archive ZIP contents to determine real format (.xapk vs .apk) & versionName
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

  const finalFilename = buildDownloadFilename({
    appTitle,
    packageId,
    versionName,
    extension: actualExt,
  });

  return {
    filePath: producedPath,
    filename: finalFilename,
    format: inspected.format,
    extension: actualExt,
    versionName,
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

/**
 * Pure-Node Android Binary XML (AXML) parser to extract `android:versionName` from `AndroidManifest.xml`.
 */
export function extractVersionFromBinaryManifest(xmlBuf: Buffer): string | null {
  try {
    if (xmlBuf.length < 16) return null;
    const rootType = xmlBuf.readUInt16LE(0);
    if (rootType !== 0x0003) return null; // RES_XML_TYPE
    const rootHeaderSize = xmlBuf.readUInt16LE(2);

    let offset = rootHeaderSize;
    const stringPool: string[] = [];

    while (offset + 8 <= xmlBuf.length) {
      const chunkType = xmlBuf.readUInt16LE(offset);
      const headerSize = xmlBuf.readUInt16LE(offset + 2);
      const chunkSize = xmlBuf.readUInt32LE(offset + 4);
      if (chunkSize < 8 || offset + chunkSize > xmlBuf.length) break;

      if (chunkType === 0x0001 && headerSize >= 28) {
        // RES_STRING_POOL_TYPE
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
        // RES_XML_START_ELEMENT_TYPE
        const extBase = offset + 16;
        const nameIdx = xmlBuf.readInt32LE(extBase + 4);
        const attrStart = xmlBuf.readUInt16LE(extBase + 8);
        const attrSize = xmlBuf.readUInt16LE(extBase + 10);
        const attrCount = xmlBuf.readUInt16LE(extBase + 12);

        const elemName = nameIdx >= 0 && nameIdx < stringPool.length ? stringPool[nameIdx] : '';
        if (elemName === 'manifest' && attrSize >= 20) {
          for (let i = 0; i < attrCount; i += 1) {
            const attrPos = extBase + attrStart + i * attrSize;
            if (attrPos + 20 > offset + chunkSize) break;
            const attrNameIdx = xmlBuf.readInt32LE(attrPos + 4);
            const rawValueIdx = xmlBuf.readInt32LE(attrPos + 8);
            const dataType = xmlBuf.readUInt8(attrPos + 15);
            const dataVal = xmlBuf.readInt32LE(attrPos + 16);

            const attrName =
              attrNameIdx >= 0 && attrNameIdx < stringPool.length ? stringPool[attrNameIdx] : '';
            if (attrName === 'versionName') {
              if (rawValueIdx >= 0 && rawValueIdx < stringPool.length) {
                return stringPool[rawValueIdx] || null;
              }
              if (dataType === 0x03 && dataVal >= 0 && dataVal < stringPool.length) {
                return stringPool[dataVal] || null;
              }
            }
          }
        }
      }

      offset += chunkSize;
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Inspects a downloaded ZIP/APK/XAPK file on disk:
 * - If it contains `manifest.json` and multiple `.apk` files (or `.obb` expansions), it is XAPK.
 * - Extracts `versionName` from `manifest.json` or `AndroidManifest.xml` (root or base APK).
 */
export async function inspectArchiveContents(filePath: string): Promise<ArchiveInspectionResult> {
  try {
    const fileBuf = fs.readFileSync(filePath);
    const outerZip = await JSZip.loadAsync(fileBuf);
    const fileNames = Object.keys(outerZip.files).filter((n) => !outerZip.files[n].dir);

    const manifestJsonKey = fileNames.find((n) => n.toLowerCase() === 'manifest.json');
    const innerApks = fileNames.filter((n) => n.toLowerCase().endsWith('.apk'));
    const obbFiles = fileNames.filter((n) => n.toLowerCase().endsWith('.obb'));

    const hasManifestJson = Boolean(manifestJsonKey);
    const isXapk = hasManifestJson && (innerApks.length > 1 || obbFiles.length > 0);
    const extension: 'apk' | 'xapk' = isXapk ? 'xapk' : 'apk';
    const format: 'APK' | 'XAPK' | 'XAPK+OBB' = isXapk
      ? obbFiles.length > 0
        ? 'XAPK+OBB'
        : 'XAPK'
      : 'APK';

    let versionName: string | null = null;

    if (manifestJsonKey) {
      try {
        const rawJson = await outerZip.files[manifestJsonKey].async('string');
        const parsed = JSON.parse(rawJson) as {
          version_name?: unknown;
          versionName?: unknown;
        };
        const candidate =
          typeof parsed.version_name === 'string'
            ? parsed.version_name
            : typeof parsed.versionName === 'string'
              ? parsed.versionName
              : '';
        versionName = sanitizeVersionForFilename(candidate) || null;
      } catch {
        // ignore invalid manifest.json
      }
    }

    if (!versionName) {
      const rootManifestKey = fileNames.find((n) => n.toLowerCase() === 'androidmanifest.xml');
      if (rootManifestKey) {
        const xmlBuf = await outerZip.files[rootManifestKey].async('nodebuffer');
        const parsedVer = extractVersionFromBinaryManifest(xmlBuf);
        versionName = sanitizeVersionForFilename(parsedVer) || null;
      }
    }

    if (!versionName && innerApks.length > 0) {
      const baseName =
        innerApks.find((n) => path.basename(n).toLowerCase() === 'base.apk') || innerApks[0];
      try {
        const innerBuf = await outerZip.files[baseName].async('nodebuffer');
        const innerZip = await JSZip.loadAsync(innerBuf);
        const manifestEntry = innerZip.files['AndroidManifest.xml'];
        if (manifestEntry && !manifestEntry.dir) {
          const xmlBuf = await manifestEntry.async('nodebuffer');
          const parsedVer = extractVersionFromBinaryManifest(xmlBuf);
          versionName = sanitizeVersionForFilename(parsedVer) || null;
        }
      } catch {
        // ignore unreadable inner APK
      }
    }

    return {
      isXapk,
      extension,
      format,
      splitCount: isXapk ? Math.max(innerApks.length, 1) : 1,
      includesObb: obbFiles.length > 0,
      hasManifestJson,
      versionName,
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
      versionName: null,
    };
  }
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

function collectAbisFromZip(zip: JSZip, abis: Set<string>): void {
  for (const entryName of Object.keys(zip.files)) {
    const entry = zip.files[entryName];
    if (entry.dir) continue;
    // Match lib/<abi>/<file>.so or lib/<abi>/...
    const match = entryName.match(/^lib\/([^/]+)\/.+$/);
    if (match?.[1]) {
      abis.add(match[1]);
    }
  }
}

/**
 * Verifies that an APK or bundled XAPK/APKS archive contains native libraries for `requestedArch`
 * inside `lib/`, OR has no `lib/` directory at all (pure Java/Kotlin app without native code).
 */
export async function verifyArchiveArchitecture(
  filePath: string,
  requestedArch: ArchType,
): Promise<ArchVerificationResult> {
  try {
    const fileBuf = fs.readFileSync(filePath);
    const outerZip = await JSZip.loadAsync(fileBuf);
    const foundAbis = new Set<string>();

    // Inspect root lib/ entries (standard .apk)
    collectAbisFromZip(outerZip, foundAbis);

    // Inspect inner .apk entries (for .xapk / .apks split bundles)
    const innerApkNames = Object.keys(outerZip.files).filter(
      (name) => !outerZip.files[name].dir && name.toLowerCase().endsWith('.apk'),
    );

    for (const innerName of innerApkNames) {
      try {
        const innerBuf = await outerZip.files[innerName].async('nodebuffer');
        const innerZip = await JSZip.loadAsync(innerBuf);
        collectAbisFromZip(innerZip, foundAbis);
      } catch {
        // Ignore non-zip inner entry if corrupted, outer check still applies
      }
    }

    if (foundAbis.size === 0) {
      return {
        valid: true,
        foundAbis: [],
        noNativeLib: true,
      };
    }

    const abiList = Array.from(foundAbis);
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
        // signers (len) -> first signer (len) -> signedData (len) -> digests (len) -> certificates (len) -> first cert (len)
        if (val.length < 16) continue;
        let p = 4; // skip signers length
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
    const fileBuf = fs.readFileSync(filePath);
    let apkBuf: Buffer = fileBuf;

    const outerZip = await JSZip.loadAsync(fileBuf);
    const hasRootManifest = Boolean(outerZip.files['AndroidManifest.xml']);
    if (!hasRootManifest) {
      const innerApks = Object.keys(outerZip.files).filter(
        (name) => !outerZip.files[name].dir && name.toLowerCase().endsWith('.apk'),
      );
      const baseName =
        innerApks.find((n) => path.basename(n).toLowerCase() === 'base.apk') || innerApks[0];
      if (baseName) {
        apkBuf = await outerZip.files[baseName].async('nodebuffer');
      }
    }

    // 1. Try APK Signature Scheme v2 / v3
    const v2v3 = extractCertSha256FromApkSigBlock(apkBuf);
    if (v2v3) return v2v3;

    // 2. Fallback to v1 JAR signature block (META-INF/*.RSA|EC|DSA)
    const apkZip = apkBuf === fileBuf ? outerZip : await JSZip.loadAsync(apkBuf);
    const sigEntryName = Object.keys(apkZip.files).find((name) =>
      /^META-INF\/[^/]+\.(RSA|EC|DSA)$/i.test(name),
    );
    if (sigEntryName) {
      const pkcs7Buf = await apkZip.files[sigEntryName].async('nodebuffer');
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

  // If Python Traceback or multi-line error, pick the final concise exception/message line
  const isTraceback = lines.some((l) => l.startsWith('Traceback (most recent call last):'));
  let summary = isTraceback ? lines[lines.length - 1] : lines.find((l) => !l.startsWith('Command failed:')) || lines[lines.length - 1];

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
