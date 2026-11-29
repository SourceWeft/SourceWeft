import assert from "node:assert/strict";
import { beforeEach, expect, test, vi } from "vitest";

/**
 * A webhook whose connector is owned by a suspended member does no work — no
 * archive, no sync run — and the event is recorded `ignored` (Issue #783). The
 * same webhook syncs again once the owner is restored.
 */

const mocks = vi.hoisted(() => ({
  insertWebhookEventRecord: vi.fn(),
  updateWebhookEventRecord: vi.fn(),
  findSourceConnectorRecordById: vi.fn(),
  listOAuthAccountRecordsByProviderAccount: vi.fn(),
  listSourceConnectorRecordsByOAuthAccount: vi.fn(),
  listWebhookEventRecords: vi.fn(),
  updateSourceConnectorRecord: vi.fn(),
  findSourceRecordByConnectorExternalId: vi.fn(),
  updateSourceRecord: vi.fn(),
  enqueueConnectorSyncJob: vi.fn(),
  createWebhookRun: vi.fn(),
}));

vi.mock("./repository", () => ({
  insertWebhookEventRecord: mocks.insertWebhookEventRecord,
  updateWebhookEventRecord: mocks.updateWebhookEventRecord,
  findSourceConnectorRecordById: mocks.findSourceConnectorRecordById,
  listOAuthAccountRecordsByProviderAccount:
    mocks.listOAuthAccountRecordsByProviderAccount,
  listSourceConnectorRecordsByOAuthAccount:
    mocks.listSourceConnectorRecordsByOAuthAccount,
  listWebhookEventRecords: mocks.listWebhookEventRecords,
  updateSourceConnectorRecord: mocks.updateSourceConnectorRecord,
}));
vi.mock("../sources", () => ({
  findSourceRecordByConnectorExternalId:
    mocks.findSourceRecordByConnectorExternalId,
  updateSourceRecord: mocks.updateSourceRecord,
}));
vi.mock("../content/queue", () => ({
  enqueueConnectorSyncJob: mocks.enqueueConnectorSyncJob,
}));
vi.mock("../../billing-host/bindings", () => ({ billingRuntime: {} }));
vi.mock("../user-suspension/store", () => ({
  isUserSuspended: async () => false,
}));

import { ConnectorWebhookService } from "./webhook-service";

const adapter = {
  parseWebhookEvent: async () => ({
    providerEventId: "evt-1",
    eventType: "updated",
    objectId: "o1",
    objectType: "doc",
    metadata: {},
  }),
  mapWebhookEventToSyncTargets: async () => [
    { action: "sync" as const, externalId: "ext-1" },
  ],
};
const registry = { getAdapter: () => adapter } as never;
const syncOrchestrator = { createWebhookRun: mocks.createWebhookRun } as never;

function request() {
  return new Request("http://webhook.test/hook", {
    method: "POST",
    body: "{}",
  });
}

const connector = {
  id: "connector-1",
  teamId: "team",
  workspaceId: "ws",
  connectorType: "notion",
  status: "active",
  createdBy: "owner",
};

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.findSourceConnectorRecordById.mockResolvedValue(connector);
  mocks.insertWebhookEventRecord.mockResolvedValue({
    id: "event-1",
    status: "received",
  });
  mocks.updateWebhookEventRecord.mockImplementation(async (input) => ({
    id: "event-1",
    ...input,
  }));
  mocks.createWebhookRun.mockResolvedValue({ id: "run-1" });
});

test("a webhook for a suspended member's connector is ignored, and syncs again after restore", async () => {
  // Suspended: the event is ignored and nothing runs.
  const suspended = new ConnectorWebhookService(
    registry,
    syncOrchestrator,
    async () => true,
  );
  const result = await suspended.receive({
    connectorType: "notion",
    request: request(),
    query: { connectorId: "connector-1" },
  });
  expect(mocks.createWebhookRun).not.toHaveBeenCalled();
  expect(mocks.enqueueConnectorSyncJob).not.toHaveBeenCalled();
  expect(mocks.updateSourceRecord).not.toHaveBeenCalled();
  const ignored = mocks.updateWebhookEventRecord.mock.calls.find(
    (call) => call[0]?.status === "ignored",
  );
  assert.ok(ignored, "the event should be recorded ignored");
  assert.equal(ignored![0].errorCode, "CONNECTOR_OWNER_SUSPENDED");
  assert.equal(result.event.status, "ignored");

  // Restored: the same webhook now queues a sync run.
  mocks.createWebhookRun.mockClear();
  mocks.enqueueConnectorSyncJob.mockClear();
  const restored = new ConnectorWebhookService(
    registry,
    syncOrchestrator,
    async () => false,
  );
  await restored.receive({
    connectorType: "notion",
    request: request(),
    query: { connectorId: "connector-1" },
  });
  expect(mocks.createWebhookRun).toHaveBeenCalledTimes(1);
  expect(mocks.enqueueConnectorSyncJob).toHaveBeenCalledTimes(1);
});
