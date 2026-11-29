// @vitest-environment jsdom

import { act, createElement } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { HttpClientError } from "@sourceweft/sdk";
import {
  button,
  click,
  flush,
  mountWithIntl,
  typeInto,
  unmountAll,
} from "@/test/react";
import { AddDevDialog } from "./add-dev-dialog";

// The Radix Checkbox and Switch render a hidden form input that measures
// itself with a ResizeObserver, which jsdom does not provide.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??=
  ResizeObserverStub;

afterEach(unmountAll);

type CheckResult = Awaited<
  ReturnType<Parameters<typeof AddDevDialog>[0]["onCheck"]>
>;

const ready: CheckResult = { ready: true, reason: "", message: "" };

function notReady(reason: string): CheckResult {
  return { ready: false, reason, message: "" };
}

const KEY = "devkey-1234-abcd-5678-efgh";

async function mountDialog(
  overrides: Partial<Parameters<typeof AddDevDialog>[0]> = {},
) {
  const onCheck = vi.fn().mockResolvedValue(ready);
  const onAdd = vi.fn().mockResolvedValue(undefined);
  const onOpenChange = vi.fn();
  await mountWithIntl(
    createElement(AddDevDialog, {
      open: true,
      onOpenChange,
      onCheck,
      onAdd,
      ...overrides,
    }),
  );
  return { onCheck, onAdd, onOpenChange };
}

function field(name: string) {
  return document.querySelector<HTMLInputElement>(`input[name="${name}"]`);
}
const sourceField = () => field("devSource")!;
const usernameField = () => field("devUsername")!;
const apiKeyField = () => field("devApiKey")!;
const nameField = () => field("devName")!;
const accountSwitch = () =>
  document.querySelector<HTMLButtonElement>("#add-dev-account")!;

function kindRadio(value: "user" | "org") {
  return document.querySelector<HTMLButtonElement>(
    `button[role="radio"][value="${value}"]`,
  )!;
}

async function chooseAccount() {
  await click(accountSwitch());
  await flush(3);
}

async function check() {
  await click(button("Check"));
  await flush(5);
}

function bodyText() {
  return document.body.textContent ?? "";
}

test("explains what is read and what is not, and where the key lives", async () => {
  await mountDialog();
  expect(bodyText()).toContain("Use my DEV account (API key)");
  // The key's own copy appears with the switch.
  await chooseAccount();
  const text = bodyText();
  expect(text).toContain("Settings");
  expect(text).toContain("Extensions");
  expect(text).toContain("DEV Community API Keys");
  expect(text).toContain(
    "Comments, reactions and publishing are not supported",
  );
  expect(text).toContain("unpublished articles are not supported yet");
});

test("the account switch is off by default and reveals the credential fields", async () => {
  await mountDialog();
  expect(accountSwitch().getAttribute("aria-checked")).toBe("false");
  // The public choice asks for a user or organization, never a credential.
  expect(sourceField()).not.toBeNull();
  expect(usernameField()).toBeNull();
  expect(apiKeyField()).toBeNull();

  await chooseAccount();
  expect(accountSwitch().getAttribute("aria-checked")).toBe("true");
  expect(sourceField()).toBeNull();
  expect(usernameField()).not.toBeNull();
  expect(usernameField().getAttribute("pattern")).toBe("^[A-Za-z0-9_]{1,30}$");
  expect(apiKeyField().type).toBe("password");
  expect(apiKeyField().getAttribute("autocomplete")).toBe("new-password");
});

test("never offers unpublished articles", async () => {
  await mountDialog();
  await chooseAccount();
  expect(document.querySelector('[role="checkbox"]')).toBeNull();
  expect(bodyText()).not.toContain("Include my unpublished articles");
});

test("the public path checks and creates dev with the first user, with no credential", async () => {
  const { onCheck, onAdd, onOpenChange } = await mountDialog();
  // Nothing to check until a user or organization is named: an empty public
  // selection must never be saved.
  expect(button("Check").disabled).toBe(true);
  typeInto(sourceField(), "  Ben  ");
  await flush(3);
  await check();

  expect(onCheck).toHaveBeenCalledWith({
    access: "public",
    items: [{ id: "user:ben", kind: "user" }],
  });
  expect(bodyText()).toContain("DEV is reachable");
  expect(button("Add").disabled).toBe(false);

  await click(button("Add"));
  await flush(5);

  expect(onAdd).toHaveBeenCalledWith({
    access: "public",
    items: [{ id: "user:ben", kind: "user" }],
    name: "DEV Community",
    periodicIndexingEnabled: false,
  });
  const sent = onAdd.mock.calls[0]![0] as Record<string, unknown>;
  expect(sent).not.toHaveProperty("credential");
  expect(sent).not.toHaveProperty("includeUnpublished");
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("an organization is chosen with the kind radio and a profile address is read", async () => {
  const { onCheck } = await mountDialog();
  expect(kindRadio("user").getAttribute("aria-checked")).toBe("true");
  await click(kindRadio("org"));
  await flush(3);
  typeInto(sourceField(), "https://dev.to/DevTeam");
  await flush(3);
  await check();
  expect(onCheck).toHaveBeenCalledWith({
    access: "public",
    items: [{ id: "org:devteam", kind: "org" }],
  });
});

test.each([
  ["an article address", "https://dev.to/ben/some-article-1abc"],
  ["another site", "https://example.com/ben"],
  ["a name with a dash", "ben-dev"],
  ["a name that is too long", "x".repeat(31)],
])("%s is rejected without calling onCheck", async (_label, value) => {
  const { onCheck } = await mountDialog();
  typeInto(sourceField(), value);
  await flush(3);
  await check();
  expect(onCheck).not.toHaveBeenCalled();
  expect(bodyText()).toContain("Enter a DEV username or organization name");
  expect(button("Add").disabled).toBe(true);
});

test("the account path checks and creates dev_account with both credential fields", async () => {
  const { onCheck, onAdd } = await mountDialog();
  await chooseAccount();
  // Both fields are needed before Check runs.
  expect(button("Check").disabled).toBe(true);
  typeInto(usernameField(), " Ben_Dev ");
  typeInto(apiKeyField(), KEY);
  await flush(3);
  await check();

  expect(onCheck).toHaveBeenCalledWith({
    access: "account",
    credential: { username: "Ben_Dev", secret: KEY },
  });
  expect(button("Add").disabled).toBe(false);

  await click(button("Add"));
  await flush(5);

  expect(onAdd).toHaveBeenCalledWith({
    access: "account",
    credential: { username: "Ben_Dev", secret: KEY },
    name: "DEV Community",
    periodicIndexingEnabled: false,
  });
  const sent = onAdd.mock.calls[0]![0] as Record<string, unknown>;
  expect(sent).not.toHaveProperty("includeUnpublished");
  expect(sent).not.toHaveProperty("items");
});

test("an invalid username is rejected before the key is sent anywhere", async () => {
  const { onCheck } = await mountDialog();
  await chooseAccount();
  typeInto(usernameField(), "ben-dev");
  typeInto(apiKeyField(), KEY);
  await flush(3);
  await check();
  expect(onCheck).not.toHaveBeenCalled();
  expect(bodyText()).toContain("letters, digits and underscores");
});

test.each([
  ["reauth_required", "rejected the username or API key"],
  ["not_found", "could not be found on DEV"],
  ["blocked_endpoint", "redirects to a different address"],
  ["rate_limited", "limiting requests"],
  ["unreachable", "could not be reached"],
  ["config_invalid", "selection is not valid"],
])(
  "a %s check result shows its own copy and keeps Add disabled",
  async (reason, text) => {
    await mountDialog({ onCheck: vi.fn().mockResolvedValue(notReady(reason)) });
    typeInto(sourceField(), "ben");
    await flush(3);
    await check();
    expect(bodyText()).toContain(text);
    expect(bodyText()).not.toContain("DEV is reachable");
    expect(button("Add").disabled).toBe(true);
  },
);

test("a wrong key check shows the key copy on the account path", async () => {
  await mountDialog({
    onCheck: vi.fn().mockResolvedValue(notReady("reauth_required")),
  });
  await chooseAccount();
  typeInto(usernameField(), "ben");
  typeInto(apiKeyField(), KEY);
  await flush(3);
  await check();
  expect(bodyText()).toContain("rejected the username or API key");
  expect(button("Add").disabled).toBe(true);
});

test("an unknown reason falls back to the generic not-ready copy", async () => {
  await mountDialog({ onCheck: vi.fn().mockResolvedValue(notReady("new")) });
  typeInto(sourceField(), "ben");
  await flush(3);
  await check();
  expect(bodyText()).toContain("Connector is not ready to sync.");
  expect(button("Add").disabled).toBe(true);
});

test("a rejected check shows the generic failure and keeps Add disabled", async () => {
  await mountDialog({ onCheck: vi.fn().mockRejectedValue(new Error("boom")) });
  typeInto(sourceField(), "ben");
  await flush(3);
  await check();
  expect(bodyText()).toContain("Could not check DEV");
  expect(button("Add").disabled).toBe(true);
});

test("editing an input or the switch after a check invalidates it", async () => {
  await mountDialog();
  typeInto(sourceField(), "ben");
  await flush(3);
  await check();
  expect(button("Add").disabled).toBe(false);

  typeInto(sourceField(), "ben2");
  await flush(3);
  expect(button("Add").disabled).toBe(true);
  expect(bodyText()).not.toContain("DEV is reachable");

  await check();
  expect(button("Add").disabled).toBe(false);
  await chooseAccount();
  expect(button("Add").disabled).toBe(true);
});

test("the API key is cleared after submit and never rendered in a URL", async () => {
  const { onAdd } = await mountDialog();
  await chooseAccount();
  typeInto(usernameField(), "ben");
  typeInto(apiKeyField(), KEY);
  await flush(3);
  await check();
  await click(button("Add"));
  await flush(5);

  expect(onAdd).toHaveBeenCalledTimes(1);
  // The key is dropped from state after the submit (the field is empty if it is
  // still mounted), and it is never placed in any anchor href or the page URL.
  const apiKey = field("devApiKey");
  if (apiKey) expect(apiKey.value).toBe("");
  for (const anchor of Array.from(document.querySelectorAll("a[href]"))) {
    expect(anchor.getAttribute("href")).not.toContain(KEY);
  }
  expect(window.location.href).not.toContain(KEY);
  expect(bodyText()).not.toContain(KEY);
});

test("the API key is never written to the console", async () => {
  const spies = (["log", "info", "warn", "error", "debug"] as const).map(
    (level) => vi.spyOn(console, level).mockImplementation(() => {}),
  );
  try {
    const onAdd = vi.fn().mockRejectedValue(new Error("nope"));
    await mountDialog({ onAdd });
    await chooseAccount();
    typeInto(usernameField(), "ben");
    typeInto(apiKeyField(), KEY);
    await flush(3);
    await check();
    await click(button("Add"));
    await flush(5);
    expect(onAdd).toHaveBeenCalledTimes(1);
    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(KEY);
    }
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

test("a failed account create clears the key and keeps the dialog open", async () => {
  const onAdd = vi.fn().mockRejectedValue(
    new HttpClientError({
      message: "exists",
      status: 409,
      statusText: "Conflict",
      code: "CONNECTOR_CREDENTIAL_ACCOUNT_EXISTS",
    }),
  );
  const { onOpenChange } = await mountDialog({ onAdd });
  await chooseAccount();
  typeInto(usernameField(), "ben");
  typeInto(apiKeyField(), KEY);
  await flush(3);
  await check();
  await click(button("Add"));
  await flush(5);

  expect(bodyText()).toContain("already exists in this workspace");
  expect(apiKeyField().value).toBe("");
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
  // The cleared key means the member must check again before adding.
  expect(button("Add").disabled).toBe(true);
});

test("a duplicate name shows the name-conflict copy", async () => {
  const onAdd = vi.fn().mockRejectedValue(
    new HttpClientError({
      message: "exists",
      status: 409,
      statusText: "Conflict",
      code: "CONNECTOR_ALREADY_EXISTS",
    }),
  );
  await mountDialog({ onAdd });
  typeInto(sourceField(), "ben");
  await flush(3);
  await check();
  await click(button("Add"));
  await flush(5);
  expect(bodyText()).toContain("connector with this name already exists");
});

test("two rapid Add clicks send one create request", async () => {
  let resolveAdd: () => void = () => {};
  const onAdd = vi.fn().mockReturnValue(
    new Promise<void>((resolve) => {
      resolveAdd = resolve;
    }),
  );
  await mountDialog({ onAdd });
  typeInto(sourceField(), "ben");
  await flush(3);
  await check();

  const add = button("Add");
  await act(async () => {
    add.click();
    add.click();
  });
  expect(onAdd).toHaveBeenCalledTimes(1);

  resolveAdd();
  await flush(5);
  expect(onAdd).toHaveBeenCalledTimes(1);
});

test("Sync automatically is off by default and can be turned on", async () => {
  const { onAdd } = await mountDialog();
  typeInto(sourceField(), "ben");
  await flush(3);
  await check();
  const checkbox =
    document.querySelector<HTMLButtonElement>("#add-dev-autosync")!;
  expect(checkbox.getAttribute("aria-checked")).toBe("false");
  await click(checkbox);
  await flush(3);
  await click(button("Add"));
  await flush(5);
  expect(onAdd).toHaveBeenCalledWith(
    expect.objectContaining({ periodicIndexingEnabled: true }),
  );
});

test("an empty name falls back to DEV Community", async () => {
  const { onAdd } = await mountDialog();
  typeInto(sourceField(), "ben");
  await flush(3);
  await check();
  typeInto(nameField(), "   ");
  await flush(3);
  await click(button("Add"));
  await flush(5);
  expect(onAdd).toHaveBeenCalledWith(
    expect.objectContaining({ name: "DEV Community" }),
  );
});

test("turning the account switch off clears the typed key and the check", async () => {
  const { onAdd } = await mountDialog();
  await chooseAccount();
  typeInto(usernameField(), "ben");
  typeInto(apiKeyField(), KEY);
  await flush(3);
  await check();
  expect(button("Add").disabled).toBe(false);

  // Off: the credential fields are gone and so is the check.
  await chooseAccount();
  expect(apiKeyField()).toBeNull();
  expect(button("Add").disabled).toBe(true);

  // On again: the key is empty, the earlier check no longer counts, and the
  // key never reaches a create.
  await chooseAccount();
  expect(apiKeyField().value).toBe("");
  expect(button("Check").disabled).toBe(true);
  expect(button("Add").disabled).toBe(true);
  expect(onAdd).not.toHaveBeenCalled();
});
