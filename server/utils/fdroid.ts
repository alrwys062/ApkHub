import { fetch as undiciFetch, type Dispatcher } from 'undici';

export interface FdroidHeadCheckResult {
  exists: boolean;
  status: number;
  error?: string;
}

/**
 * Verifies whether a package exists in the F-Droid repository before attempting any download.
 * Sends a lightweight HEAD request to https://f-droid.org/api/v1/packages/<PACKAGE>.
 */
export async function checkFdroidPackageExists(
  packageId: string,
  dispatcher?: Dispatcher,
  parentSignal?: AbortSignal,
): Promise<FdroidHeadCheckResult> {
  const url = `https://f-droid.org/api/v1/packages/${encodeURIComponent(packageId)}`;
  const timeoutSignal = AbortSignal.timeout(5_000);
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeoutSignal]) : timeoutSignal;

  try {
    const res = await undiciFetch(url, {
      method: 'HEAD',
      dispatcher,
      signal,
    });
    return {
      exists: res.ok,
      status: res.status,
      error: res.ok ? undefined : `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      exists: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
