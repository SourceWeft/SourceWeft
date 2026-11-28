import type {
  ConnectorAdapter,
  ConnectorManifest,
} from "@sourceweft/contracts";
import type {
  CapabilityConnectorContribution,
  CreateConnectorAdapters,
} from "@sourceweft/contracts/capability-host-services";
import { toBackendBookstackManifest } from "./backend-manifest";

/**
 * BookStack is gated behind a strict boolean deployment switch, exactly like
 * the other optional connectors (e.g. GHOST_CONNECTOR_ENABLED): absent, empty,
 * `false`, or `0` leaves it unregistered so the catalog hides it; `true` or
 * `1` registers it; any other value is a misconfiguration and the host
 * refuses to start. The switch is read before `credentialedFetch`, so a
 * disabled deployment never fails startup over a fetch it will not use. When
 * enabled, BookStack needs the host's credentialed fetch and fails fast rather
 * than falling back to an unrestricted one.
 */
export const createConnectorAdapters: CreateConnectorAdapters = ({
  env,
  credentialedFetch,
}): CapabilityConnectorContribution => {
  const activation = env
    .get("BOOKSTACK_CONNECTOR_ENABLED")
    ?.trim()
    .toLowerCase();
  if (!activation || activation === "false" || activation === "0") {
    return { adapters: [], agentToolDefs: [] };
  }
  if (activation !== "true" && activation !== "1") {
    throw new Error("BOOKSTACK_CONNECTOR_ENABLED must be true, false, 1, or 0");
  }
  if (!credentialedFetch) {
    throw new Error(
      "BookStack connector requires a host-provided credentialedFetch; the host did not supply one",
    );
  }
  return { adapters: [createPlaceholderAdapter()], agentToolDefs: [] };
};

// replaced in Task 6: the real adapter (discover, extract, selection actions)
// is added there. Until then this placeholder only carries the manifest so the
// flag-gated registration and the catalog entry can be verified.
function createPlaceholderAdapter(): ConnectorAdapter {
  return {
    capabilityId: "sourceweft/bookstack",
    getManifest: (): ConnectorManifest => toBackendBookstackManifest(),
    credentialIdentity(): string {
      throw new Error("BookStack adapter is not implemented yet");
    },
    discover() {
      throw new Error("BookStack adapter is not implemented yet");
    },
    extract() {
      throw new Error("BookStack adapter is not implemented yet");
    },
    executeAction() {
      throw new Error("BookStack adapter is not implemented yet");
    },
  };
}
