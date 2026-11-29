import type { ApkProvider } from './types.ts';
import { apkeepProvider } from './apkeepProvider.ts';
import { gplayapiProvider } from './gplayapiProvider.ts';
import { googlePlayApkeepProvider } from './googlePlayApkeepProvider.ts';
import { gplaycliProvider } from './gplaycliProvider.ts';
import { auroraDispenserProvider } from './auroraDispenserProvider.ts';

export const PROVIDERS_MAP: Record<ApkProvider['id'], ApkProvider> = {
  apkeep: apkeepProvider,
  gplayapi: gplayapiProvider,
  'google-play': googlePlayApkeepProvider,
  gplaycli: gplaycliProvider,
  'aurora-dispenser': auroraDispenserProvider,
};

export async function getProvidersAvailability(): Promise<Record<string, boolean>> {
  const entries = await Promise.all(
    Object.values(PROVIDERS_MAP).map(async (provider) => {
      const ok = await provider.checkAvailable();
      return [provider.id, ok] as const;
    }),
  );
  return Object.fromEntries(entries);
}
