// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { AdminUserDetailResponse } from "@sourceweft/contracts";

const api = vi.hoisted(() => ({
  getAdminUser: vi.fn(),
  suspendAdminUser: vi.fn(),
  unsuspendAdminUser: vi.fn(),
}));
vi.mock("../../../../../lib/admin-users", async (original) => ({
  ...(await original<typeof import("../../../../../lib/admin-users")>()),
  ...api,
}));

import { UserDetailAdmin } from "./user-detail-admin";
import {
  button,
  buttons,
  click,
  flush,
  mountWithIntl,
  typeInto,
  unmountAll,
  withIntl,
} from "@/test/react";

let container: HTMLDivElement;
afterEach(async () => {
  await unmountAll();
  vi.resetAllMocks();
});

function detail(
  over: Partial<AdminUserDetailResponse> = {},
): AdminUserDetailResponse {
  return {
    user: {
      id: "u1",
      email: "ada@example.com",
      name: "Ada Lovelace",
      username: "ada_l",
      emailVerified: true,
      createdAt: "2026-01-02T03:04:05.000Z",
      isAdmin: true,
      suspended: false,
    },
    signInMethods: ["credential", "github"],
    lastSeenAt: "2026-03-04T05:06:07.000Z",
    teams: [
      { teamId: "t-own", name: "Ada's space", kind: "personal", role: "owner" },
      { teamId: "t-eng", name: "Engines", kind: "team", role: "member" },
    ],
    billing: {
      accounts: [
        {
          teamId: "t-own",
          planFamily: "individual_pro",
          cycleSource: "provider_subscription",
          cycleEndAt: "2026-04-01T00:00:00.000Z",
          monthlyCreditsBalance: 7100,
          addOnCreditsBalance: 250,
          creditsReserved: 30,
          creditsConsumedThisCycle: 900,
        },
        {
          teamId: "t-eng",
          planFamily: "team_standard",
          cycleSource: "manual",
          cycleEndAt: "2026-04-15T00:00:00.000Z",
          monthlyCreditsBalance: 4200,
          addOnCreditsBalance: 0,
          creditsReserved: 0,
          creditsConsumedThisCycle: 15,
        },
      ],
      ledger: [
        {
          id: "l1",
          teamId: "t-eng",
          eventType: "consume",
          unitType: "credit",
          delta: -12,
          balanceAfter: 4200,
          feature: "chat",
          createdAt: "2026-03-04T05:00:00.000Z",
        },
        {
          id: "l2",
          teamId: "t-own",
          eventType: "grant",
          unitType: "credit",
          delta: 8000,
          balanceAfter: 8000,
          feature: "monthly_grant",
          createdAt: "2026-03-01T00:00:00.000Z",
        },
      ],
    },
    suspension: null,
    ...over,
  };
}

async function render(userId = "u1") {
  const mounted = await mountWithIntl(<UserDetailAdmin userId={userId} />);
  container = mounted.container;
  await flush(2);
  return mounted;
}

const section = (name: string) =>
  container.querySelector(`section[aria-label="${name}"]`);
const rows = (name: string) =>
  [...section(name)!.querySelectorAll("tbody tr")].map(
    (row) => row.textContent ?? "",
  );

const profileValue = (label: string) =>
  [...section("Profile")!.querySelectorAll("dt")].find(
    (node) => node.textContent === label,
  )?.nextElementSibling?.textContent;

test("shows profile, sign-in methods, teams, each billing account and the ledger", async () => {
  api.getAdminUser.mockResolvedValue(detail());
  await render();
  expect(api.getAdminUser).toHaveBeenCalledWith("u1");

  expect(
    container.querySelector('a[href="/dashboard/admin/users"]'),
  ).not.toBeNull();
  const profile = section("Profile")!.textContent!;
  for (const text of [
    "ada@example.com",
    "Ada Lovelace",
    "ada_l",
    "u1",
    "2026",
    "Email verified",
    "Last active",
  ]) {
    expect(profile).toContain(text);
  }
  // The label "Admin status" also holds "Admin", so read the value alone.
  expect(profileValue("Admin status")).toBe("Admin");

  const methods = section("Sign-in methods")!.textContent!;
  expect(methods).toContain("Email and password");
  expect(methods).toContain("GitHub");

  const teams = rows("Teams");
  expect(teams).toHaveLength(2);
  expect(teams[0]).toContain("Ada's space");
  expect(teams[0]).toContain("Personal");
  expect(teams[0]).toContain("owner");
  expect(teams[1]).toContain("Engines");
  expect(teams[1]).toContain("member");

  const accounts = rows("Billing accounts");
  expect(accounts).toHaveLength(2);
  for (const text of ["Ada's space", "Pro", "7,100", "250", "30", "900"]) {
    expect(accounts[0]).toContain(text);
  }
  for (const text of ["Engines", "Team", "4,200", "15"]) {
    expect(accounts[1]).toContain(text);
  }

  const ledger = rows("Recent credit activity");
  expect(ledger).toHaveLength(2);
  for (const text of ["Engines", "consume", "chat", "-12", "4,200"]) {
    expect(ledger[0]).toContain(text);
  }
  for (const text of ["Ada's space", "grant", "monthly_grant", "+8,000"]) {
    expect(ledger[1]).toContain(text);
  }
});

test("a user with no name is titled by email, which may wrap", async () => {
  const base = detail();
  api.getAdminUser.mockResolvedValue(
    detail({
      user: { ...base.user, name: null, username: null, isAdmin: false },
    }),
  );
  await render();
  const heading = container.querySelector("h1")!;
  expect(heading.textContent).toBe("ada@example.com");
  expect(heading.querySelector(".break-words")).not.toBeNull();
  expect(profileValue("Name")).toBe("—");
  expect(profileValue("Admin status")).toBe("Not an admin");
});

test("without billing there is no billing section", async () => {
  api.getAdminUser.mockResolvedValue(detail({ billing: null }));
  await render();
  expect(section("Teams")).not.toBeNull();
  expect(section("Billing accounts")).toBeNull();
  expect(section("Recent credit activity")).toBeNull();
});

test("no linked sign-in account says so", async () => {
  api.getAdminUser.mockResolvedValue(
    detail({ signInMethods: [], lastSeenAt: null }),
  );
  await render();
  expect(section("Sign-in methods")!.textContent).toContain(
    "No linked sign-in account.",
  );
});

test("an unknown user and a failed load each say so", async () => {
  api.getAdminUser.mockRejectedValue(
    Object.assign(new Error("User not found"), { status: 404 }),
  );
  await render();
  expect(container.textContent).toContain("This user could not be found.");
  expect(buttons("Try again", container)).toHaveLength(0);

  await unmountAll();
  api.getAdminUser
    .mockReset()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(detail());
  await render();
  expect(container.textContent).toContain("offline");
  await click(button("Try again", container));
  await flush(2);
  expect(container.textContent).toContain("ada@example.com");
  expect(container.textContent).not.toContain("offline");
});

test("another user id never shows the previous user's record", async () => {
  let resolveFirst!: (value: AdminUserDetailResponse) => void;
  api.getAdminUser.mockResolvedValueOnce(detail());
  const mounted = await render("u1");
  expect(container.textContent).toContain("ada@example.com");

  api.getAdminUser.mockReturnValueOnce(
    new Promise<AdminUserDetailResponse>((resolve) => {
      resolveFirst = resolve;
    }),
  );
  await mounted.render(withIntl(<UserDetailAdmin userId="u2" />));
  expect(container.textContent).not.toContain("ada@example.com");

  // u2 is still loading when u3 is opened; its late answer is dropped.
  const base = detail();
  api.getAdminUser.mockResolvedValueOnce(
    detail({ user: { ...base.user, id: "u3", email: "cy@example.com" } }),
  );
  await mounted.render(withIntl(<UserDetailAdmin userId="u3" />));
  await flush(2);
  resolveFirst(
    detail({ user: { ...base.user, id: "u2", email: "bob@example.com" } }),
  );
  await flush(2);
  expect(container.textContent).toContain("cy@example.com");
  expect(container.textContent).not.toContain("bob@example.com");
});

/** A user an admin may act on: `detail()` itself is an admin on a paid plan. */
function member(
  over: Partial<AdminUserDetailResponse> = {},
): AdminUserDetailResponse {
  const base = detail();
  return detail({
    user: { ...base.user, isAdmin: false },
    billing: null,
    ...over,
  });
}

function suspended(reason = "Spam sign-ups"): AdminUserDetailResponse {
  const base = member();
  return member({
    user: { ...base.user, suspended: true },
    suspension: {
      reason,
      suspendedBy: "admin-9",
      createdAt: "2026-05-06T07:08:09.000Z",
    },
  });
}

const dialog = () =>
  document.querySelector<HTMLElement>('[role="alertdialog"]');
const reasonField = () => dialog()!.querySelector("textarea")!;
const type = (value: string) => act(async () => typeInto(reasonField(), value));

async function openDialog(label: string) {
  await click(button(label, container));
  expect(dialog()).not.toBeNull();
}

test("confirming needs a reason", async () => {
  api.getAdminUser.mockResolvedValue(member());
  api.suspendAdminUser.mockResolvedValue(suspended());
  await render();
  await openDialog("Suspend");
  const confirm = () => button("Suspend account", dialog()!);
  expect(reasonField().maxLength).toBe(500);
  expect(dialog()!.textContent).toContain("sign in again");
  expect(dialog()!.textContent).toContain("extension");
  expect(confirm().disabled).toBe(true);
  await type("   ");
  expect(confirm().disabled).toBe(true);
  await type("  Spam sign-ups ");
  expect(confirm().disabled).toBe(false);

  await click(confirm());
  await flush(2);
  expect(api.suspendAdminUser).toHaveBeenCalledWith("u1", "Spam sign-ups");
  // The answer replaces the record: no reload needed.
  expect(dialog()).toBeNull();
  expect(container.textContent).toContain("Spam sign-ups");
  expect(buttons("Restore", container)).toHaveLength(1);
  expect(api.getAdminUser).toHaveBeenCalledTimes(1);
});

test("a failed suspend keeps the typed reason and shows the error", async () => {
  api.getAdminUser.mockResolvedValue(member());
  let reject!: (error: unknown) => void;
  api.suspendAdminUser.mockReturnValueOnce(
    new Promise((_, rej) => {
      reject = rej;
    }),
  );
  await render();
  await openDialog("Suspend");
  await type("Abuse");
  await click(button("Suspend account", dialog()!));
  // In flight: neither button can be used.
  expect(button("Suspending…", dialog()!).disabled).toBe(true);
  expect(button("Cancel", dialog()!).disabled).toBe(true);

  await act(async () => reject(new Error("revocation failed")));
  await flush(2);
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain(
    "revocation failed",
  );
  expect(reasonField().value).toBe("Abuse");
  expect(button("Suspend account", dialog()!).disabled).toBe(false);

  // Cancelling starts the next attempt from nothing.
  await click(button("Cancel", dialog()!));
  await openDialog("Suspend");
  expect(reasonField().value).toBe("");
  expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
});

test("admins have no suspend button", async () => {
  api.getAdminUser.mockResolvedValue(detail());
  await render();
  expect(container.textContent).toContain("ada@example.com");
  expect(buttons("Suspend", container)).toHaveLength(0);
  expect(buttons("Restore", container)).toHaveLength(0);
});

test("a suspended admin can still be restored (#783)", async () => {
  // Suspended before joining the admin list: no suspend, but restore is offered.
  const base = suspended();
  api.getAdminUser.mockResolvedValue({
    ...base,
    user: { ...base.user, isAdmin: true },
  });
  api.unsuspendAdminUser.mockResolvedValue(member());
  await render();
  expect(buttons("Suspend", container)).toHaveLength(0);
  expect(buttons("Restore", container)).toHaveLength(1);

  await openDialog("Restore");
  await click(button("Restore account", dialog()!));
  await flush(2);
  expect(api.unsuspendAdminUser).toHaveBeenCalledWith("u1", undefined);
  expect(section("Account suspended")).toBeNull();
});

test("a suspended user shows the reason and offers restore", async () => {
  api.getAdminUser.mockResolvedValue(suspended());
  api.unsuspendAdminUser.mockResolvedValue(member());
  await render();
  const status = section("Account suspended")!.textContent!;
  for (const text of ["Spam sign-ups", "admin-9", "May 6, 2026"]) {
    expect(status).toContain(text);
  }
  expect(buttons("Suspend", container)).toHaveLength(0);

  await openDialog("Restore");
  expect(dialog()!.textContent).toContain("sign in again");
  expect(dialog()!.textContent).toContain("extension");
  // A restore needs no reason.
  const confirm = button("Restore account", dialog()!);
  expect(confirm.disabled).toBe(false);
  await click(confirm);
  await flush(2);
  expect(api.unsuspendAdminUser).toHaveBeenCalledWith("u1", undefined);
  expect(dialog()).toBeNull();
  expect(section("Account suspended")).toBeNull();
  expect(buttons("Suspend", container)).toHaveLength(1);
});

test("paid plans add the subscription notice", async () => {
  const notice = "Paid subscriptions are not cancelled automatically.";
  const { billing } = detail();
  api.getAdminUser.mockResolvedValueOnce(member({ billing }));
  await render();
  await openDialog("Suspend");
  expect(dialog()!.textContent).toContain(notice);

  await unmountAll();
  api.getAdminUser.mockResolvedValueOnce(
    member({
      billing: {
        accounts: [{ ...billing!.accounts[0]!, planFamily: "individual_free" }],
        ledger: [],
      },
    }),
  );
  await render();
  await openDialog("Suspend");
  expect(dialog()!.textContent).not.toContain(notice);
});

test("a late suspend answer never lands on another user", async () => {
  api.getAdminUser.mockResolvedValueOnce(member());
  let resolve!: (value: AdminUserDetailResponse) => void;
  api.suspendAdminUser.mockReturnValueOnce(
    new Promise<AdminUserDetailResponse>((res) => {
      resolve = res;
    }),
  );
  const mounted = await render("u1");
  await openDialog("Suspend");
  await type("Abuse");
  await click(button("Suspend account", dialog()!));

  const base = member();
  api.getAdminUser.mockResolvedValueOnce(
    member({ user: { ...base.user, id: "u2", email: "bob@example.com" } }),
  );
  await mounted.render(withIntl(<UserDetailAdmin userId="u2" />));
  await flush(2);
  await act(async () => resolve(suspended()));
  await flush(2);
  expect(dialog()).toBeNull();
  expect(container.textContent).toContain("bob@example.com");
  expect(container.textContent).not.toContain("Spam sign-ups");
});

const MAY_BE_RECORDED = "The suspension may already be recorded";
const serverError = () =>
  Object.assign(new Error("revocation failed"), { status: 500 });

test("a 500 after the suspension was recorded keeps the dialog and says so", async () => {
  api.getAdminUser
    .mockResolvedValueOnce(member())
    .mockResolvedValueOnce(suspended("Abuse"));
  api.suspendAdminUser
    .mockRejectedValueOnce(serverError())
    .mockResolvedValueOnce(suspended("Abuse"));
  await render();
  await openDialog("Suspend");
  await type("Abuse");
  await click(button("Suspend account", dialog()!));
  await flush(4);

  // The record behind the dialog is current; the dialog keeps its state.
  expect(api.getAdminUser).toHaveBeenCalledTimes(2);
  expect(section("Account suspended")).not.toBeNull();
  expect(reasonField().value).toBe("Abuse");
  expect(dialog()!.textContent).toContain("revocation failed");
  expect(dialog()!.textContent).toContain(MAY_BE_RECORDED);

  // Confirming again still suspends, which re-runs the revocation.
  await click(button("Suspend account", dialog()!));
  await flush(4);
  expect(api.suspendAdminUser).toHaveBeenCalledTimes(2);
  expect(api.unsuspendAdminUser).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();
  // Focus goes back to the button that opened the dialog, now Restore.
  await act(() => new Promise((done) => setTimeout(done, 0)));
  expect(document.activeElement).toBe(button("Restore", container));
});

test("a refused suspend does not claim it may be recorded", async () => {
  api.getAdminUser.mockResolvedValue(member());
  api.suspendAdminUser.mockRejectedValue(
    Object.assign(new Error("Admin accounts cannot be suspended."), {
      status: 409,
    }),
  );
  await render();
  await openDialog("Suspend");
  await type("Abuse");
  await click(button("Suspend account", dialog()!));
  await flush(4);
  expect(dialog()!.textContent).toContain("cannot be suspended");
  expect(dialog()!.textContent).not.toContain(MAY_BE_RECORDED);
});

test("a suspended account can have its access revoked again", async () => {
  api.getAdminUser.mockResolvedValue(suspended());
  let reject!: (error: unknown) => void;
  api.suspendAdminUser
    .mockReturnValueOnce(
      new Promise((_, rej) => {
        reject = rej;
      }),
    )
    .mockResolvedValueOnce(suspended());
  await render();

  await click(button("Revoke access again", container));
  // Restoring waits, so the two answers cannot cross.
  expect(button("Revoking…", container).disabled).toBe(true);
  expect(button("Restore", container).disabled).toBe(true);
  await act(async () => reject(serverError()));
  await flush(4);
  expect(section("Account suspended")!.textContent).toContain(
    "revocation failed",
  );

  await click(button("Revoke access again", container));
  await flush(4);
  expect(api.suspendAdminUser).toHaveBeenLastCalledWith("u1", "Spam sign-ups");
  const status = section("Account suspended")!.textContent!;
  expect(status).toContain("Access revoked.");
  expect(status).not.toContain("revocation failed");
  expect(button("Restore", container).disabled).toBe(false);
});
