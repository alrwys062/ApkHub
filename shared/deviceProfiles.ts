export interface CountryProfile {
  code: string;
  nameAr: string;
  nameEn: string;
  language: string;
}

export interface DeviceProfile {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  defaultArch: 'arm64-v8a' | 'armeabi-v7a';
  defaultSdk: number;
  userAgent: string;
}

export const SUPPORTED_COUNTRIES: CountryProfile[] = [
  { code: 'US', nameAr: 'الولايات المتحدة (US)', nameEn: 'United States (US)', language: 'en_US' },
  { code: 'SA', nameAr: 'السعودية (SA)', nameEn: 'Saudi Arabia (SA)', language: 'ar_SA' },
  { code: 'AE', nameAr: 'الإمارات (AE)', nameEn: 'United Arab Emirates (AE)', language: 'ar_AE' },
  { code: 'EG', nameAr: 'مصر (EG)', nameEn: 'Egypt (EG)', language: 'ar_EG' },
  { code: 'GB', nameAr: 'المملكة المتحدة (GB)', nameEn: 'United Kingdom (GB)', language: 'en_GB' },
  { code: 'DE', nameAr: 'ألمانيا (DE)', nameEn: 'Germany (DE)', language: 'de_DE' },
  { code: 'JP', nameAr: 'اليابان (JP)', nameEn: 'Japan (JP)', language: 'ja_JP' },
  { code: 'TR', nameAr: 'تركيا (TR)', nameEn: 'Turkey (TR)', language: 'tr_TR' },
];

export const DEVICE_PROFILES: DeviceProfile[] = [
  {
    id: 'pixel_8_pro',
    name: 'Google Pixel 8 Pro (arm64-v8a)',
    manufacturer: 'Google',
    model: 'Pixel 8 Pro',
    defaultArch: 'arm64-v8a',
    defaultSdk: 34,
    userAgent: 'Android-Finsky/41.2.29-31 (api=3,versionCode=84122910,sdk=34,device=husky,hardware=husky,product=husky)',
  },
  {
    id: 'galaxy_s24_ultra',
    name: 'Samsung Galaxy S24 Ultra (arm64-v8a)',
    manufacturer: 'Samsung',
    model: 'SM-S928B',
    defaultArch: 'arm64-v8a',
    defaultSdk: 34,
    userAgent: 'Android-Finsky/41.2.29-31 (api=3,versionCode=84122910,sdk=34,device=e3q,hardware=qcom,product=e3qxxx)',
  },
  {
    id: 'xiaomi_redmi_note',
    name: 'Redmi Note 13 (arm64-v8a)',
    manufacturer: 'Xiaomi',
    model: '23129RA5FL',
    defaultArch: 'arm64-v8a',
    defaultSdk: 33,
    userAgent: 'Android-Finsky/40.8.32-29 (api=3,versionCode=84083210,sdk=33,device=sapphire,hardware=qcom,product=sapphire_global)',
  },
  {
    id: 'legacy_armeabi',
    name: 'Android Legacy Device (armeabi-v7a)',
    manufacturer: 'Generic',
    model: 'ARMv7-Compat',
    defaultArch: 'armeabi-v7a',
    defaultSdk: 28,
    userAgent: 'Android-Finsky/38.4.20-21 (api=3,versionCode=83842010,sdk=28,device=generic_arm,hardware=generic,product=generic)',
  },
];

export const ANDROID_VERSIONS = [
  { api: 35, label: 'Android 15 (API 35)' },
  { api: 34, label: 'Android 14 (API 34)' },
  { api: 33, label: 'Android 13 (API 33)' },
  { api: 31, label: 'Android 12 (API 31)' },
  { api: 30, label: 'Android 11 (API 30)' },
  { api: 29, label: 'Android 10 (API 29)' },
  { api: 26, label: 'Android 8.0 (API 26)' },
];
