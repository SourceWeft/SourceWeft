import type { CapabilityManifestInput } from "@sourceweft/capability-contracts";
import { bookstackConnectorContribution } from "./contribution";

export const builtinBookstackConnectorCapabilityManifest = {
  schemaVersion: 1,
  id: "sourceweft/bookstack",
  kind: "connector",
  name: "BookStack Connector",
  version: "0.1.0",
  entry: "./src/index.ts",
  connectors: [bookstackConnectorContribution],
} as const satisfies CapabilityManifestInput;
