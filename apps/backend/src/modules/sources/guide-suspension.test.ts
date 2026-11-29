import assert from "node:assert/strict";
import { beforeEach, expect, test, vi } from "vitest";
import type { ContentBillingPort } from "../content/billing-port";
import type { GuidePayerPorts } from "./guide-payer";

/**
 * A suspended payer's guide generation does no model work (Issue #783): the
 * guide is left `pending` with `NO_PAYER`, exactly as a guide with no payer at
 * all, so the resume sweep retries it harmlessly until the payer is restored.
 */

const mocks = vi.hoisted(() => ({
  findSourceRecord: vi.fn(),
  upsertGuideRecord: vi.fn(),
  generateGuideContent: vi.fn(),
}));

vi.mock("./repository", () => ({ findSourceRecord: mocks.findSourceRecord }));
vi.mock("./guide-repository", () => ({
  upsertGuideRecord: mocks.upsertGuideRecord,
  findGuideRecord: vi.fn(),
  listResumableGuides: vi.fn(),
  toSourceGuide: vi.fn(),
}));
vi.mock("./guide-generation", () => ({
  generateGuideContent: mocks.generateGuideContent,
}));

import { processSourceGuideJob } from "./guide-service";

const payerPorts: GuidePayerPorts = {
  resolveAccess: async () => ({ role: "owner" }) as never,
  resolveResponsibleUserId: async () => "payer",
  resolveBillingOrganizationId: async () => "billing-org",
};

const job = {
  teamId: "team",
  workspaceId: "ws",
  sourceId: "source",
  initiatorUserId: "payer",
  trigger: "manual" as const,
  isFinalAttempt: true,
  scopeId: "scope",
};

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.findSourceRecord.mockResolvedValue({
    id: "source",
    status: "indexed",
    contentText: "something to guide",
    contentHash: "hash",
    title: "A source",
  });
});

test("source-guide-generate does nothing for a suspended payer", async () => {
  const result = await processSourceGuideJob(job, {
    billing: {} as ContentBillingPort,
    payerPorts,
    isSuspended: async () => true,
  });

  assert.deepEqual(result, { status: "pending", reason: "no-payer" });
  // No model work: the guide waits as NO_PAYER instead of generating.
  expect(mocks.generateGuideContent).not.toHaveBeenCalled();
  const pendingWrite = mocks.upsertGuideRecord.mock.calls.find(
    (call) => call[0]?.status === "pending",
  );
  assert.ok(pendingWrite, "the guide should be written pending");
  assert.equal(pendingWrite![0].errorCode, "NO_PAYER");
});

test("an active payer's guide generates as before", async () => {
  mocks.generateGuideContent.mockResolvedValue("# Guide");
  const result = await processSourceGuideJob(job, {
    billing: {} as ContentBillingPort,
    payerPorts,
    isSuspended: async () => false,
  });

  assert.deepEqual(result, { status: "ready" });
  expect(mocks.generateGuideContent).toHaveBeenCalledTimes(1);
});
