import assert from "node:assert/strict";
import test from "node:test";
import {
  respondAgentConfirmationRequestSchema,
  toolApprovalResumeSchema,
  toolConfirmationDecisionSchema,
  toolTrustRuleScopeSchema,
} from "../src/agent-confirmations";

test("approve_always joins the original decisions", () => {
  assert.deepEqual(toolConfirmationDecisionSchema.options, [
    "approve",
    "reject",
    "approve_always",
  ]);
  assert.equal(toolConfirmationDecisionSchema.safeParse("allow").success, false);
});

test("the trust payload carries only granularity and TTL", () => {
  const parsed = respondAgentConfirmationRequestSchema.parse({
    decision: "approve_always",
    trust: { scope: "tool", ttlSeconds: 3600 },
  });
  assert.deepEqual(parsed.trust, { scope: "tool", ttlSeconds: 3600 });
});

test("a client cannot name the subject of the grant it is asking for", () => {
  const parsed = respondAgentConfirmationRequestSchema.parse({
    decision: "approve_always",
    trust: {
      scope: "tool",
      toolName: "gmail_delete_email",
      connectorId: "connector-9",
      allowedRiskLevels: ["high"],
    },
  });
  assert.deepEqual(parsed.trust, { scope: "tool" });
});

test("TTL is bounded on the wire", () => {
  assert.equal(
    respondAgentConfirmationRequestSchema.safeParse({
      decision: "approve_always",
      trust: { ttlSeconds: 91 * 24 * 60 * 60 },
    }).success,
    false,
  );
  assert.equal(
    respondAgentConfirmationRequestSchema.safeParse({
      decision: "approve_always",
      trust: { ttlSeconds: 0 },
    }).success,
    false,
  );
});

test("existing approve/reject payloads are unchanged", () => {
  assert.equal(
    respondAgentConfirmationRequestSchema.parse({ decision: "approve" }).trust,
    undefined,
  );
});

test("only scopes the trust rule query can match are offered", () => {
  assert.deepEqual(toolTrustRuleScopeSchema.options, ["tool", "target"]);
});

test("resume accepts exactly one of decisions, askUser, currentPage", () => {
  const accepts = (value: unknown) =>
    toolApprovalResumeSchema.safeParse(value).success;

  assert.equal(accepts({ decisions: [{ type: "approve" }] }), true);
  assert.equal(
    accepts({ askUser: { status: "answered", answers: ["a"] } }),
    true,
  );
  assert.equal(accepts({ currentPage: { status: "ok", captureId: "c1" } }), true);

  // none of the three
  assert.equal(accepts({}), false);
  assert.equal(accepts({ decisions: [] }), false);

  // two at once
  assert.equal(
    accepts({
      decisions: [{ type: "approve" }],
      askUser: { status: "answered", answers: ["a"] },
    }),
    false,
  );
  assert.equal(
    accepts({
      decisions: [{ type: "approve" }],
      currentPage: { status: "ok", captureId: "c1" },
    }),
    false,
  );
  assert.equal(
    accepts({
      askUser: { status: "answered", answers: ["a"] },
      currentPage: { status: "ok", captureId: "c1" },
    }),
    false,
  );
  // all three
  assert.equal(
    accepts({
      decisions: [{ type: "approve" }],
      askUser: { status: "answered", answers: ["a"] },
      currentPage: { status: "ok", captureId: "c1" },
    }),
    false,
  );
});

test("a currentPage resume that failed cannot carry a captureId", () => {
  assert.equal(
    toolApprovalResumeSchema.safeParse({
      currentPage: { status: "declined", captureId: "c1" },
    }).success,
    false,
  );
  assert.equal(
    toolApprovalResumeSchema.safeParse({
      currentPage: { status: "declined" },
    }).success,
    true,
  );
});

test("sourceweft-only payloads (connector/mcp/sandbox actions) still resume with decisions", () => {
  // Existing callers always pair sourceweft.* execution refs with decisions;
  // this stays valid after the three-way refine.
  const parsed = toolApprovalResumeSchema.parse({
    decisions: [{ type: "approve" }],
    sourceweft: { hitlInterruptId: "interrupt_1" },
  });
  assert.equal(parsed.decisions.length, 1);
});
