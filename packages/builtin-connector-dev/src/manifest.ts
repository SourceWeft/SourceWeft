import type { CapabilityManifestInput } from "@sourceweft/capability-contracts";
import { devConnectorContribution } from "./contribution";
import { devAccountConnectorContribution } from "./login-contribution";

export const builtinDevConnectorCapabilityManifest = {
  schemaVersion: 1,
  id: "sourceweft/dev",
  kind: "connector",
  name: "DEV Community Connector",
  version: "0.1.0",
  entry: "./src/index.ts",
  // One package capability, two connector contributions sharing the DEV API
  // machinery (the capability model declares connectors as a list).
  connectors: [devConnectorContribution, devAccountConnectorContribution],
} as const satisfies CapabilityManifestInput;
