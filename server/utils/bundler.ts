import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';

export interface BundledOutput {
  filePath: string;
  filename: string;
  format: string;
  includesObb: boolean;
  splitCount: number;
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
