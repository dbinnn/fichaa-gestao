import { validPublicAuth, type PublicAuthConfig } from "../shared/public-auth";
export async function loadPublicAuth(
  fetcher: typeof fetch,
): Promise<PublicAuthConfig | null> {
  try {
    const response = await fetcher("/api/public-config", {
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (response.ok) {
      const config = await response.json();
      return validPublicAuth(config) ? config : null;
    }
  } catch {
    /* Leave login disabled until the office server is reachable. */
  }
  return null;
}
