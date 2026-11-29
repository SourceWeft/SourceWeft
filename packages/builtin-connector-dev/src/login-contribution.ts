import type { ConnectorContribution } from "@sourceweft/capability-contracts";
import {
  devAccountItemsSchema,
  devActions,
  devSelection,
  devSync,
} from "./contribution";

/** The member's own DEV articles, read with an API key. The username and key
 * are stored encrypted as a connector account and are never part of the
 * configuration below. */
export const devAccountConnectorContribution = {
  id: "dev_account",
  title: "DEV Community (account)",
  auth: { kind: "credential", scheme: "api_key" },
  sync: devSync(),
  actions: devActions("dev_account"),
  configSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      items: devAccountItemsSchema,
      // Unpublished articles are read only when asked for.
      includeUnpublished: { type: "boolean", default: false },
    },
  },
  selection: devSelection("dev_account"),
} as const satisfies ConnectorContribution;
