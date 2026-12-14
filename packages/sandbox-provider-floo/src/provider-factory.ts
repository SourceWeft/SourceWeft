import type { SandboxProviderFactory } from "@sourceweft/builtin-tool-sandbox";
import { FlooSandboxProvider } from "./floo-provider";

export type FlooProviderFactoryConfig = {
  apiKey: string;
  apiUrl: string;
  orgId?: string;
  appName?: string;
  dockerfile?: string;
  maxOutputChars: number;
};

export function createFlooSandboxProviderFactory(
  factoryConfig: FlooProviderFactoryConfig,
): SandboxProviderFactory {
  return {
    id: "floo",
    createProvider() {
      return new FlooSandboxProvider({
        apiKey: factoryConfig.apiKey,
        apiUrl: factoryConfig.apiUrl,
        orgId: factoryConfig.orgId,
        appName: factoryConfig.appName,
        dockerfile: factoryConfig.dockerfile,
        maxOutputChars: factoryConfig.maxOutputChars,
      });
    },
    getConfigurationStatus() {
      const missing = [
        factoryConfig.apiKey ? null : "FLOO_API_KEY",
      ].filter((value): value is string => value !== null);

      return {
        configured: missing.length === 0,
        missing,
        metadata: {
          apiKeyConfigured: Boolean(factoryConfig.apiKey),
          apiUrlConfigured: Boolean(factoryConfig.apiUrl),
          orgIdConfigured: Boolean(factoryConfig.orgId),
          appNameConfigured: Boolean(factoryConfig.appName),
          dockerfileConfigured: Boolean(factoryConfig.dockerfile),
        },
      };
    },
  };
}
