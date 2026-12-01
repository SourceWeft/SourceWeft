import { expect, test, vi } from "vitest";
import {
  decideMemoryEligibility,
  type MemoryEligibilityFacts,
} from "./decision";

const eligible: MemoryEligibilityFacts = {
  thread: {
    origin: "user",
    parentThreadId: null,
    createdBy: "user-1",
    visibility: "private",
    memoryEnabled: true,
    workspaceMemoryEnabled: true,
  },
  hasShareLink: false,
  userMemoryEnabled: true,
  isMember: true,
};
const thread = eligible.thread!;

function decide(facts: MemoryEligibilityFacts) {
  return decideMemoryEligibility(
    { userId: "user-1", unattended: false },
    async () => facts,
  );
}

test("a user's own private chat with every switch on is eligible", async () => {
  await expect(decide(eligible)).resolves.toEqual({ ok: true });
});

test("an unattended turn is refused before anything is read", async () => {
  const readFacts = vi.fn(async () => eligible);
  await expect(
    decideMemoryEligibility({ userId: "user-1", unattended: true }, readFacts),
  ).resolves.toEqual({ ok: false, reason: "unattended" });
  expect(readFacts).not.toHaveBeenCalled();
});

test("a failed read is an error, never an answer", async () => {
  await expect(
    decideMemoryEligibility(
      { userId: "user-1", unattended: false },
      async () => {
        throw new Error("database unavailable");
      },
    ),
  ).rejects.toThrow("database unavailable");
});

// Each step breaks one more fact, from the last check to the first, so every
// assertion shows that reason winning over all the ones already broken.
test("reasons are decided in a fixed order", async () => {
  const steps: Array<[string, (f: MemoryEligibilityFacts) => void]> = [
    ["not_member", (f) => void (f.isMember = false)],
    ["thread_off", (f) => void (f.thread!.memoryEnabled = false)],
    ["workspace_off", (f) => void (f.thread!.workspaceMemoryEnabled = false)],
    ["user_off", (f) => void (f.userMemoryEnabled = false)],
    ["shared", (f) => void (f.hasShareLink = true)],
    ["not_private", (f) => void (f.thread!.visibility = "workspace")],
    ["not_owner", (f) => void (f.thread!.createdBy = "user-2")],
    ["thread_origin", (f) => void (f.thread!.origin = "scheduled")],
  ];
  const facts = structuredClone(eligible);
  for (const [reason, breakFact] of steps) {
    breakFact(facts);
    await expect(decide(facts)).resolves.toEqual({ ok: false, reason });
  }
});

test("only a top-level chat the user started qualifies", async () => {
  for (const patch of [
    { origin: "subagent" },
    { origin: "scheduled" },
    { origin: "assistant_router" },
    { origin: "assistant_ticket" },
    { parentThreadId: "parent-1" },
  ]) {
    await expect(
      decide({ ...eligible, thread: { ...thread, ...patch } }),
    ).resolves.toEqual({ ok: false, reason: "thread_origin" });
  }
});

test("anything but private visibility and a matching creator is refused", async () => {
  for (const visibility of ["workspace", "public_link"]) {
    await expect(
      decide({ ...eligible, thread: { ...thread, visibility } }),
    ).resolves.toEqual({ ok: false, reason: "not_private" });
  }
  await expect(
    decide({ ...eligible, thread: { ...thread, createdBy: null } }),
  ).resolves.toEqual({ ok: false, reason: "not_owner" });
  await expect(decide({ ...eligible, thread: null })).resolves.toEqual({
    ok: false,
    reason: "not_owner",
  });
});
