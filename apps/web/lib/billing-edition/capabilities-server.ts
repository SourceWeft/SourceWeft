import "server-only";

import { unstable_cache } from "next/cache";
import type { DeploymentCapabilities } from "@sourceweft/contracts/deployment-capabilities";
import { DeploymentClient, HttpClient } from "@sourceweft/sdk";

import { internalApiBaseUrl } from "../internal-api-base-url";

const CAPABILITIES_REVALIDATE_SECONDS = 300;

const cachedCapabilities = unstable_cache(
  async () => {
    const http = new HttpClient({
      baseUrl: internalApiBaseUrl(),
      credentials: "omit",
    });
    return new DeploymentClient(http).getCapabilities();
  },
  ["deployment-capabilities"],
  { revalidate: CAPABILITIES_REVALIDATE_SECONDS },
);

/**
 * Seeds the client provider so capability-gated marketing content (pricing) is
 * in the server HTML instead of appearing after a browser round-trip. Returns
 * null on failure so the client falls back to fetching them itself.
 */
export async function resolveDeploymentCapabilities(): Promise<DeploymentCapabilities | null> {
  try {
    return await cachedCapabilities();
  } catch {
    return null;
  }
}
