import type {
  CapabilityConnectorContribution,
  CreateConnectorAdapters,
} from "@sourceweft/contracts/capability-host-services";
import type {
  ConnectorAdapter,
  ConnectorManifest,
} from "@sourceweft/contracts/connectors";
import { toBackendDevManifest } from "./backend-manifest";
import { toBackendDevAccountManifest } from "./login-backend-manifest";

const CAPABILITY_ID = "sourceweft/dev";

// replaced in Task 5: the real adapter factory (scan, extract, selection
// actions, readiness, credential identity) lands there. Until then the enabled
// branch registers these minimal, valid adapters so the registry and any
// startup check that iterates adapters see both connector types.
function placeholderAdapter(
  manifest: ConnectorManifest,
  credential: boolean,
): ConnectorAdapter {
  const notImplemented = (): never => {
    throw new Error("DEV connector is not implemented yet");
  };
  return {
    capabilityId: CAPABILITY_ID,
    getManifest: () => manifest,
    ...(credential ? { credentialIdentity: notImplemented } : {}),
    async *discover() {
      notImplemented();
    },
    extract: async () => notImplemented(),
    executeAction: async () => notImplemented(),
  };
}

/**
 * DEV Community is gated behind a strict boolean deployment switch, exactly
 * like the other optional connectors: absent, empty, `false`, or `0` leaves it
 * unregistered so the catalog hides it; `true` or `1` registers it; any other
 * value is a misconfiguration and the host refuses to start. The switch is read
 * before either fetch seam, so a disabled deployment never fails startup over a
 * fetch it will not use.
 *
 * The one switch registers both connectors this package ships (the public one
 * and the API key one), so both appear in the catalog when it is on and neither
 * when it is off. When enabled, the public connector needs the host's
 * public-internet-only fetch and the account connector the credentialed fetch;
 * a missing seam fails fast rather than falling back to another fetch.
 */
export const createConnectorAdapters: CreateConnectorAdapters = ({
  env,
  publicFetch,
  credentialedFetch,
}): CapabilityConnectorContribution => {
  const activation = env.get("DEV_CONNECTOR_ENABLED")?.trim().toLowerCase();
  if (!activation || activation === "false" || activation === "0") {
    return { adapters: [], agentToolDefs: [] };
  }
  if (activation !== "true" && activation !== "1") {
    throw new Error("DEV_CONNECTOR_ENABLED must be true, false, 1, or 0");
  }
  if (!publicFetch) {
    throw new Error(
      "DEV connector requires a host-provided publicFetch; the host did not supply one",
    );
  }
  if (!credentialedFetch) {
    throw new Error(
      "DEV connector requires a host-provided credentialedFetch; the host did not supply one",
    );
  }
  return {
    adapters: [
      placeholderAdapter(toBackendDevManifest(), false),
      placeholderAdapter(toBackendDevAccountManifest(), true),
    ],
    agentToolDefs: [],
  };
};
