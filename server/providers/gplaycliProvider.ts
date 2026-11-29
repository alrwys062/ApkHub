import type { ApkProvider, ProviderDownloadContext, ProviderDownloadResult } from './types.ts';

/**
 * gplaycli is permanently disabled due to persistent upstream Python TypeError issues.
 */
export const gplaycliProvider: ApkProvider = {
  id: 'gplaycli',
  name: 'gplaycli (Python)',

  async checkAvailable(): Promise<boolean> {
    return false;
  },

  async download(_ctx: ProviderDownloadContext): Promise<ProviderDownloadResult> {
    return {
      success: false,
      error: 'gplaycli provider is permanently disabled.',
    };
  },
};
