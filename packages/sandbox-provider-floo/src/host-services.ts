import type {
  CreateSandboxProviderFactories,
  CreateSandboxProviderFactoriesInput,
} from "@sourceweft/builtin-tool-sandbox";
import { createFlooSandboxProviderFactory } from "./provider-factory";

/**
 * This capability's half of the `sandbox_provider` host-service contract.
 *
 * Every name read here is Floo's own, mirroring the Daytona and Cloudflare
 * capabilities' pattern: the generic host never learns a vendor's env var
 * names. The names are the ones Floo's published Python SDK (`floo-sandbox`)
 * reads: `FLOO_API_KEY` for the key, `FLOO_API_URL` for the API base
 * (default https://api.getfloo.com), and `FLOO_ORG_ID` for the org a
 * person's key acts in. `FLOO_SANDBOX_APP` and `FLOO_SANDBOX_DOCKERFILE`
 * name the app sandboxes are created on and the image they run.
 *
 * The factory is always returned even when unconfigured: readiness is
 * reported through `getConfigurationStatus()` so the operator sees
 * "FLOO_API_KEY is missing" rather than "no provider registered for
 * 'floo'".
 */
export const createSandboxProviderFactories: CreateSandboxProviderFactories = ({
  env,
  limits,
}: CreateSandboxProviderFactoriesInput) => [
  createFlooSandboxProviderFactory({
    apiKey: env.get("FLOO_API_KEY")?.trim() ?? "",
    apiUrl: stripTrailingSlash(env.get("FLOO_API_URL")?.trim() ?? ""),
    orgId: env.get("FLOO_ORG_ID")?.trim() ?? "",
    appName: env.get("FLOO_SANDBOX_APP")?.trim() ?? "",
    dockerfile: env.get("FLOO_SANDBOX_DOCKERFILE") ?? "",
    maxOutputChars: limits.maxOutputChars,
  }),
];

function stripTrailingSlash(value: string) {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}
