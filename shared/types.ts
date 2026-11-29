export type ArchType = 'arm64-v8a' | 'armeabi-v7a';
export type PackageFormat = 'apk' | 'xapk';

export interface AppSearchResultItem {
  packageId: string;
  title: string;
  developer: string;
  icon: string;
  rating: string;
  isFree: boolean;
  priceText: string;
  categoryType?: 'app' | 'game';
}

export interface FileAnalysisMetadata {
  filePackageName: string | null;
  fileAppName: string | null;
  versionName: string | null;
  versionCode: string | null;
  minSdk: number | null;
  targetSdk: number | null;
  libArchs: string[];
  packageMatched: boolean;
  archMatched: boolean;
}

export interface AppMetadata {
  packageId: string;
  title: string;
  titleEn?: string;
  developer: string;
  version: string;
  versionCode?: string;
  size: string;
  estimatedSizeBytes?: number | null;
  updatedOn: string;
  androidRequired: string;
  installs: string;
  rating: string;
  category: string;
  description: string;
  icon: string;
  screenshots: string[];
  isFree: boolean;
  priceText: string;
  containsAds: boolean;
  hasObbHint: boolean;
  metadataSource: 'google-play' | 'f-droid';
  country: string;
  cachedAvailable?: {
    cacheKey: string;
    filename: string;
    sizeBytes: number;
    sha256: string;
    certSha256?: string | null;
    format: string;
    providerUsed: string;
    sourceUsed?: string;
    versionName?: string | null;
    requestedArch?: ArchType;
    actualArch?: ArchType;
    preferredFormat?: PackageFormat;
    isSplitArchive?: boolean;
    fallbackToArmv7?: boolean;
    archWarningAr?: string | null;
    archWarningEn?: string | null;
    fileInfo?: FileAnalysisMetadata;
    expiresAt: string;
  } | null;
}

export interface ProviderConfig {
  id: 'apkeep' | 'gplayapi' | 'google-play' | 'gplaycli' | 'aurora-dispenser';
  name: string;
  descriptionAr: string;
  descriptionEn: string;
  enabled: boolean;
  hidden?: boolean;
  priority: number;
  binaryAvailable?: boolean;
  sourcesLabel: string;
}

export interface DownloadJobEvent {
  jobId: string;
  packageId: string;
  status: 'queued' | 'checking-cache' | 'fetching' | 'bundling' | 'hashing' | 'completed' | 'failed';
  percent: number;
  downloadedBytes?: number;
  totalBytes?: number | null;
  isEstimatedTotal?: boolean;
  speedBytesPerSec?: number;
  startedAt?: string;
  slowDownloadWarning?: boolean;
  slowReason?: 'slow_speed' | 'large_file';
  stalledProviderNoticeAr?: string;
  stalledProviderNoticeEn?: string;
  stageLabelAr?: string;
  stageLabelEn?: string;
  queuePosition?: number;
  activeProvider?: string;
  triedProviders: string[];
  messageAr: string;
  messageEn: string;
  result?: {
    cacheKey: string;
    downloadUrl: string;
    filename: string;
    sizeBytes: number;
    sha256: string;
    certSha256?: string | null;
    format: string;
    providerUsed: string;
    sourceUsed?: string;
    versionName?: string | null;
    requestedArch?: ArchType;
    actualArch?: ArchType;
    preferredFormat?: PackageFormat;
    isSplitArchive?: boolean;
    fallbackToArmv7?: boolean;
    archWarningAr?: string | null;
    archWarningEn?: string | null;
    fileInfo?: FileAnalysisMetadata;
    fromCache: boolean;
    expiresAt: string;
    includesObb: boolean;
    splitCount: number;
  };
  errorCode?: string;
  errorDetails?: string;
}

export interface BlockedPackageEntry {
  packageId: string;
  reason: string;
  blockedAt: string;
}

export interface ErrorLogEntry {
  id: string;
  timestamp: string;
  level: 'error' | 'warn' | 'info';
  source: string;
  packageId?: string;
  message: string;
}

export interface DownloadLogEntry {
  id: string;
  timestamp: string;
  packageId: string;
  appTitle: string;
  filename: string;
  format: string;
  sizeBytes: number;
  requestedArch: ArchType;
  actualArch: ArchType;
  versionName?: string | null;
  providerUsed: string;
  sourceUsed: string;
  fromCache: boolean;
  durationMs?: number;
  avgSpeedBytesPerSec?: number;
}

export interface ReportEntry {
  id: string;
  timestamp: string;
  packageId: string;
  type: 'dmca' | 'malware' | 'paid' | 'other';
  email: string;
  details: string;
  status: 'open' | 'resolved';
}

export interface CacheEntry {
  cacheKey: string;
  packageId: string;
  arch: ArchType;
  actualArch?: ArchType;
  androidApi: number;
  preferredFormat?: PackageFormat;
  format: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  certSha256?: string | null;
  providerUsed: string;
  sourceUsed?: string;
  versionName?: string | null;
  isSplitArchive?: boolean;
  fallbackToArmv7?: boolean;
  archWarningAr?: string | null;
  archWarningEn?: string | null;
  fileInfo?: FileAnalysisMetadata;
  includesObb: boolean;
  splitCount: number;
  createdAt: string;
  expiresAt: string;
}

export interface BrokenSourceReportEntry {
  id: string;
  timestamp: string;
  sourceId: string;
  sourceName: string;
  packageId: string;
  url: string;
}

export interface BrokenSourceSummary {
  sourceId: string;
  sourceName: string;
  count: number;
  lastReportedAt: string;
  recentPackages: string[];
}

export interface RejectedFileInfo {
  id: string;
  filename: string;
  packageId: string;
  sizeBytes: number;
  reason: string;
  source: string;
  libArchs: string[];
  createdAt: string;
  expiresAt: string;
}

export interface AdminDashboardData {
  stats: {
    totalLookups: number;
    totalDownloads: number;
    cacheHits: number;
    blockedAttempts: number;
    paidRejected: number;
    cacheCount: number;
    cacheTotalBytes: number;
  };
  providers: ProviderConfig[];
  blockedPackages: BlockedPackageEntry[];
  errorLogs: ErrorLogEntry[];
  downloadLogs: DownloadLogEntry[];
  reports: ReportEntry[];
  brokenSourceReports?: BrokenSourceReportEntry[];
  brokenSourceSummary?: BrokenSourceSummary[];
  cacheEntries: CacheEntry[];
  lastRejectedFile?: RejectedFileInfo | null;
  cacheSettings: {
    ttlHours: number;
    maxEntries: number;
  };
  proxies: {
    defaultProxy: string;
    byCountry: Record<string, string>;
    envOverrides: Record<string, boolean>;
  };
}
