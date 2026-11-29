import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import type { ArchType } from '../../shared/types.ts';

export interface BundledOutput {
  filePath: string;
  filename: string;
  format: string;
  includesObb: boolean;
  splitCount: number;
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
}): Promise<BundledOutput | null> {
  const { packageId, appTitle, workDir } = params;
  if (!fs.existsSync(workDir)) return null;

  const entries = walkFiles(workDir);
  if (entries.length === 0) return null;

  const xapkFile = entries.find((f) => f.toLowerCase().endsWith('.xapk') || f.toLowerCase().endsWith('.apks'));
  if (xapkFile) {
    const ext = path.extname(xapkFile).toLowerCase();
    return {
      filePath: xapkFile,
      filename: `${packageId}${ext}`,
      format: ext === '.apks' ? 'APKS' : 'XAPK',
      includesObb: false,
      splitCount: 1,
    };
  }

  const apkFiles = entries.filter((f) => f.toLowerCase().endsWith('.apk'));
  const obbFiles = entries.filter((f) => f.toLowerCase().endsWith('.obb'));

  if (apkFiles.length === 0) return null;

  // Single standard APK with no OBB
  if (apkFiles.length === 1 && obbFiles.length === 0 && params.preferredFormat === 'apk') {
    return {
      filePath: apkFiles[0],
      filename: `${packageId}.apk`,
      format: 'APK',
      includesObb: false,
      splitCount: 1,
    };
  }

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

  const manifest = {
    xapk_version: 2,
    package_name: packageId,
    name: appTitle || packageId,
    split_apks: splitManifest,
    ...(expansions.length > 0 ? { expansions } : {}),
  };

  zip.file('manifest.json', JSON.stringify(manifest, null, 2));

  const outPath = path.join(workDir, `${packageId}.xapk`);
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  fs.writeFileSync(outPath, buffer);

  return {
    filePath: outPath,
    filename: `${packageId}.xapk`,
    format: obbFiles.length > 0 ? 'XAPK+OBB' : 'XAPK',
    includesObb: obbFiles.length > 0,
    splitCount: apkFiles.length,
  };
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
