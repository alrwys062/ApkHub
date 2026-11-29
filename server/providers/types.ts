import type { ArchType, PackageFormat } from '../../shared/types.ts';

export interface ProviderDownloadContext {
  packageId: string;
  appTitle: string;
  arch: ArchType;
  androidApi: number;
  country: string;
  deviceProfileId: string;
  preferredFormat: PackageFormat;
  workDir: string;
  proxyUrl: string;
  signal: AbortSignal;
  onProgress: (percent: number, messageAr: string, messageEn: string) => void;
}

export interface ProviderDownloadResult {
  success: boolean;
  filePath?: string;
  filename?: string;
  format?: string;
  sourceUsed?: string;
  versionName?: string | null;
  actualArch?: ArchType;
  isSplitArchive?: boolean;
  fallbackToArmv7?: boolean;
  includesObb?: boolean;
  splitCount?: number;
  error?: string;
}

export interface ApkProvider {
  id: 'apkeep' | 'gplayapi' | 'google-play' | 'gplaycli' | 'aurora-dispenser';
  name: string;
  checkAvailable(): Promise<boolean>;
  download(ctx: ProviderDownloadContext): Promise<ProviderDownloadResult>;
}
