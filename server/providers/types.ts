import type { ArchType, PackageFormat } from '../../shared/types.ts';

export interface ProgressByteMetrics {
  downloadedBytes?: number;
  totalBytes?: number | null;
  speedBytesPerSec?: number;
}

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
  onProgress: (
    percent: number,
    messageAr: string,
    messageEn: string,
    metrics?: ProgressByteMetrics,
  ) => void;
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
  archWarningAr?: string | null;
  archWarningEn?: string | null;
  onlyAvailableArchs?: string[];
  includesObb?: boolean;
  splitCount?: number;
  fileTooLarge?: boolean;
  stallTimedOut?: boolean;
  error?: string;
}

export interface ApkProvider {
  id: 'apkeep' | 'gplayapi' | 'google-play' | 'gplaycli' | 'aurora-dispenser';
  name: string;
  checkAvailable(): Promise<boolean>;
  download(ctx: ProviderDownloadContext): Promise<ProviderDownloadResult>;
}
