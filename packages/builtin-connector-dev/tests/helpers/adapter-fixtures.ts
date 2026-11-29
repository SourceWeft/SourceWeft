import type { ConnectorPublicFetchScope } from "@sourceweft/contracts/capability-host-services";
import { createDevAdapter, type DevAdapterInput } from "../../src/adapter";
import {
  createFakeDev,
  DEFAULT_API_KEY,
  sampleState,
  type FakeDev,
  type FakeDevOptions,
} from "./fake-dev";

type AdapterLimits = NonNullable<DevAdapterInput["limits"]>;

/** The stored credential of the fake's account, as the create flow encrypts it. */
export const CREDENTIAL = { username: "ben", secret: DEFAULT_API_KEY };

export type Harness = {
  fake: FakeDev;
  opened: () => number;
  closed: () => number;
  warnings: Array<{ message: string; meta?: Record<string, unknown> }>;
  adapter: ReturnType<typeof createDevAdapter>;
};

export function harness(input: {
  flavor: "public" | "account";
  fake?: FakeDevOptions;
  limits?: AdapterLimits;
}): Harness {
  const fake = createFakeDev(input.fake ?? sampleState());
  let opened = 0;
  let closed = 0;
  const warnings: Array<{ message: string; meta?: Record<string, unknown> }> =
    [];
  const scope = (): ConnectorPublicFetchScope => {
    opened += 1;
    return {
      fetch: fake.fetch,
      close: async () => {
        closed += 1;
      },
    };
  };
  const logger = {
    warn(message: string, meta?: Record<string, unknown>) {
      warnings.push({ message, meta });
    },
  };
  const limits: AdapterLimits = { minRequestGapMs: 0, ...input.limits };
  const adapter =
    input.flavor === "public"
      ? createDevAdapter({
          flavor: "public",
          publicFetch: scope,
          logger,
          limits,
        })
      : createDevAdapter({
          flavor: "account",
          credentialedFetch: scope,
          logger,
          limits,
        });
  return {
    fake,
    opened: () => opened,
    closed: () => closed,
    warnings,
    adapter,
  };
}

/** `[{ id, kind }]` where each kind is the id's own prefix. */
export const sel = (...ids: string[]): Array<{ id: string; kind: string }> =>
  ids.map((id) => ({ id, kind: id.slice(0, id.indexOf(":")) }));

export const publicConfig = (
  items: Array<{ id: string; kind: string }> = sel("user:ben"),
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({ items, ...extra });

export const accountConfig = (
  items: Array<{ id: string; kind: string }> = [],
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({ items, ...extra });

/** The stored credential token. */
export const credentialToken = (
  credential: { username: string; secret: string } = CREDENTIAL,
): string => JSON.stringify(credential);

export const baseInput = (
  config: Record<string, unknown>,
  accessToken = "",
  connectorType = "dev",
) => ({
  teamId: "t",
  workspaceId: "w",
  connectorId: "c",
  connectorType,
  config,
  accessToken,
});

export const actionInput = (
  actionType: string,
  request: Record<string, unknown>,
  config: Record<string, unknown>,
  accessToken = "",
) => ({
  teamId: "t",
  workspaceId: "w",
  connectorId: "c",
  connectorType: actionType.split(".")[0] ?? "dev",
  actionType,
  request,
  config,
  accessToken,
  idempotencyKey: "k",
});
