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
import { AddBookstackDialog } from "./add-bookstack-dialog";

// The Radix Checkbox renders a hidden form input that measures itself with a
// ResizeObserver, which jsdom does not provide.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??=
  ResizeObserverStub;

afterEach(unmountAll);

type CheckResult = Awaited<
  ReturnType<Parameters<typeof AddBookstackDialog>[0]["onCheck"]>
>;

const ready: CheckResult = { ready: true, reason: "", message: "" };

function notReady(reason: string): CheckResult {
  return { ready: false, reason, message: "" };
}

const SITE = "https://wiki.example.com";
const TOKEN_ID = "hZrQ3pLx8vTn2WcYdKs9AoUe5GbMjF1i";
const TOKEN_SECRET = "Xe7dNq4RtVyH0sBuCaJ6mLw2PgKz8ZfO";

async function mountDialog(
  overrides: Partial<Parameters<typeof AddBookstackDialog>[0]> = {},
) {
  const onCheck = vi.fn().mockResolvedValue(ready);
  const onAdd = vi.fn().mockResolvedValue(undefined);
  const onOpenChange = vi.fn();
  await mountWithIntl(
    createElement(AddBookstackDialog, {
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
  return document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
}
const urlField = () => field("bookstackSiteUrl");
const idField = () => field("bookstackTokenId");
const secretField = () => field("bookstackTokenSecret");
const nameField = () => field("bookstackName");

async function fill(url = SITE, id = TOKEN_ID, secret = TOKEN_SECRET) {
  typeInto(urlField(), url);
  typeInto(idField(), id);
  typeInto(secretField(), secret);
  await flush(3);
}

async function check() {
  await click(button("Check connection"));
  await flush(5);
}

function bodyText() {
  return document.body.textContent ?? "";
}

test("the token secret is a password input that autocompletes nothing; the id and URL are plain", async () => {
  await mountDialog();
  expect(secretField().type).toBe("password");
  expect(secretField().getAttribute("autocomplete")).toBe("new-password");
  expect(secretField().maxLength).toBe(256);
  expect(idField().type).toBe("text");
  expect(idField().getAttribute("autocomplete")).toBe("off");
  expect(urlField().type).toBe("url");
});

test("says where the token is created, the permission it needs and what is read", async () => {
  await mountDialog();
  const text = bodyText();
  expect(text).toContain("My Account");
  expect(text).toContain("API Tokens");
  expect(text).toContain("Create Token");
  expect(text).toContain("Access System API");
  expect(text).toMatch(/can view/i);
  expect(text).toMatch(/comments, attachments and drafts are not supported/i);
});

test("Check is disabled until the URL, token id and token secret are entered", async () => {
  await mountDialog();
  expect(button("Check connection").disabled).toBe(true);
  typeInto(urlField(), SITE);
  await flush(3);
  expect(button("Check connection").disabled).toBe(true);
  typeInto(idField(), TOKEN_ID);
  await flush(3);
  expect(button("Check connection").disabled).toBe(true);
  typeInto(secretField(), TOKEN_SECRET);
  await flush(3);
  expect(button("Check connection").disabled).toBe(false);
});

test.each([
  ["http", "http://wiki.example.com"],
  ["a port", "https://wiki.example.com:6875"],
  ["userinfo", "https://user:pw@wiki.example.com"],
  ["an IP literal", "https://127.0.0.1"],
  ["a query", "https://wiki.example.com/?key=abc"],
])(
  "a BookStack URL with %s is rejected without calling onCheck",
  async (_l, url) => {
    const { onCheck } = await mountDialog();
    await fill(url);
    await check();
    expect(onCheck).not.toHaveBeenCalled();
    expect(bodyText()).toContain("starting with https://");
    expect(urlField().getAttribute("aria-invalid")).toBe("true");
  },
);

test.each([
  ["a space", "abc def"],
  ["a colon", "abc:def"],
])("a token id with %s is rejected without calling onCheck", async (_l, id) => {
  const { onCheck } = await mountDialog();
  await fill(SITE, id);
  await check();
  expect(onCheck).not.toHaveBeenCalled();
  expect(bodyText()).toContain("Token ID");
  expect(idField().getAttribute("aria-invalid")).toBe("true");
});

test("a token secret with a space is rejected without calling onCheck", async () => {
  const { onCheck } = await mountDialog();
  await fill(SITE, TOKEN_ID, "abc def");
  await check();
  expect(onCheck).not.toHaveBeenCalled();
  expect(bodyText()).toContain("Token secret without spaces");
  expect(secretField().getAttribute("aria-invalid")).toBe("true");
});

test("check then add sends the normalised URL and both token parts, and creates the connector", async () => {
  const { onCheck, onAdd, onOpenChange } = await mountDialog();
  typeInto(urlField(), `  ${SITE}/  `);
  typeInto(idField(), TOKEN_ID);
  typeInto(secretField(), TOKEN_SECRET);
  await flush(3);
  expect(button("Add site").disabled).toBe(true);
  await check();

  expect(onCheck).toHaveBeenCalledTimes(1);
  expect(onCheck).toHaveBeenCalledWith({
    siteUrl: SITE,
    tokenId: TOKEN_ID,
    tokenSecret: TOKEN_SECRET,
  });
  expect(bodyText()).toContain("Site verified");
  expect(nameField().value).toBe("BookStack");
  expect(button("Add site").disabled).toBe(false);

  typeInto(nameField(), "Team wiki");
  await flush(3);
  await click(button("Add site"));
  await flush(5);

  expect(onAdd).toHaveBeenCalledTimes(1);
  expect(onAdd).toHaveBeenCalledWith({
    siteUrl: SITE,
    tokenId: TOKEN_ID,
    tokenSecret: TOKEN_SECRET,
    name: "Team wiki",
    // Scheduled reconciliation is opt-in.
    periodicIndexingEnabled: false,
  });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("an empty name falls back to BookStack", async () => {
  const { onAdd } = await mountDialog();
  await fill();
  await check();
  typeInto(nameField(), "   ");
  await flush(3);
  await click(button("Add site"));
  await flush(5);
  expect(onAdd).toHaveBeenCalledWith(
    expect.objectContaining({ name: "BookStack" }),
  );
});

test("Sync automatically is off by default and can be turned on", async () => {
  const { onAdd } = await mountDialog();
  await fill();
  await check();
  const checkbox = document.querySelector<HTMLButtonElement>(
    "#add-bookstack-autosync",
  )!;
  expect(checkbox.getAttribute("aria-checked")).toBe("false");
  await click(checkbox);
  await flush(3);
  await click(button("Add site"));
  await flush(5);
  expect(onAdd).toHaveBeenCalledWith(
    expect.objectContaining({ periodicIndexingEnabled: true }),
  );
});

test.each([
  ["url", async () => typeInto(urlField(), "https://other.example.com")],
  ["token id", async () => typeInto(idField(), "0123456789abcdef")],
  ["token secret", async () => typeInto(secretField(), "0123456789abcdef")],
])("editing the %s after a check invalidates it", async (_field, edit) => {
  await mountDialog();
  await fill();
  await check();
  expect(button("Add site").disabled).toBe(false);

  await edit();
  await flush(3);
  expect(button("Add site").disabled).toBe(true);
  expect(bodyText()).not.toContain("Site verified");
});

test.each([
  ["reauth_required", "BookStack rejected this API token"],
  ["no_api_access", "Access System API"],
  ["not_a_bookstack_site", "not a BookStack site"],
  ["blocked_endpoint", "address the site itself uses"],
  ["config_invalid", "BookStack URL is not valid"],
  ["unreachable", "could not be reached"],
  ["rate_limited", "limiting requests"],
])(
  "a %s check result shows its own copy and keeps Add disabled",
  async (reason, text) => {
    await mountDialog({ onCheck: vi.fn().mockResolvedValue(notReady(reason)) });
    await fill();
    await check();
    expect(bodyText()).toContain(text);
    expect(button("Add site").disabled).toBe(true);
  },
);

test("an unknown reason falls back to the generic not-ready copy", async () => {
  await mountDialog({
    onCheck: vi.fn().mockResolvedValue(notReady("something_new")),
  });
  await fill();
  await check();
  expect(button("Add site").disabled).toBe(true);
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
});

test("a check that throws shows a retryable message and keeps Add disabled", async () => {
  await mountDialog({
    onCheck: vi.fn().mockRejectedValue(new Error("network down")),
  });
  await fill();
  await check();
  expect(bodyText()).toContain("Could not check the site");
  expect(button("Add site").disabled).toBe(true);
});

test("a successful Add clears the token secret and id from the form before it closes", async () => {
  const { onOpenChange } = await mountDialog();
  await fill(SITE, "TokenIdAAA111", "SecretSecret777");
  await check();
  await click(button("Add site"));
  await flush(5);

  expect(onOpenChange).toHaveBeenCalledWith(false);
  // The test keeps the dialog mounted, so the cleared state is observable.
  expect(secretField().value).toBe("");
  expect(idField().value).toBe("");
  expect(document.body.innerHTML).not.toContain("SecretSecret777");
  expect(button("Add site").disabled).toBe(true);
});

test.each([
  ["CONNECTOR_CREDENTIAL_ACCOUNT_EXISTS", "already exists in this workspace"],
  ["CONNECTOR_ALREADY_EXISTS", "name already exists"],
  ["CONNECTOR_CREDENTIAL_NOT_ALLOWED", "not allowed by this deployment"],
])(
  "a failed Add with %s clears both token parts, hides them and shows the BookStack copy",
  async (code, text) => {
    const onAdd = vi.fn().mockRejectedValue(
      new HttpClientError({
        message: "conflict",
        status: 409,
        statusText: "Conflict",
        code,
      }),
    );
    const { onOpenChange } = await mountDialog({ onAdd });
    await fill(SITE, "TokenIdAAA111", "SecretSecret777");
    await check();
    await click(button("Add site"));
    await flush(5);

    expect(bodyText()).toContain(text);
    // The duplicate-site message is about the site, not a library or a key.
    expect(bodyText()).not.toMatch(/library/i);
    expect(secretField().value).toBe("");
    expect(idField().value).toBe("");
    expect(document.body.innerHTML).not.toContain("SecretSecret777");
    expect(button("Add site").disabled).toBe(true);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  },
);

test("a failed check never renders the token secret", async () => {
  await mountDialog({
    onCheck: vi.fn().mockRejectedValue(new Error("SecretSecret777 leaked")),
  });
  await fill(SITE, TOKEN_ID, "SecretSecret777");
  await check();
  expect(bodyText()).not.toContain("SecretSecret777");
});

test("the token never appears in any rendered URL or attribute", async () => {
  await mountDialog();
  await fill(SITE, "TokenIdAAA111", "SecretSecret777");
  await check();
  const urlAttributes = Array.from(
    document.querySelectorAll("[href], [src], [action]"),
  )
    .map(
      (node) =>
        `${node.getAttribute("href")} ${node.getAttribute("src")} ${node.getAttribute("action")}`,
    )
    .join(" ");
  for (const value of ["SecretSecret777", "TokenIdAAA111"]) {
    expect(urlAttributes).not.toContain(value);
    expect(urlField().value).not.toContain(value);
  }
  expect(bodyText()).not.toContain("SecretSecret777");
});

test("a check that finishes after an input changed is ignored", async () => {
  let resolveCheck: (value: CheckResult) => void = () => {};
  const onCheck = vi.fn().mockReturnValue(
    new Promise<CheckResult>((resolve) => {
      resolveCheck = resolve;
    }),
  );
  await mountDialog({ onCheck });
  await fill();
  await click(button("Check connection"));
  typeInto(urlField(), "https://other.example.com");
  await flush(3);
  resolveCheck(ready);
  await flush(5);

  expect(button("Add site").disabled).toBe(true);
  expect(bodyText()).not.toContain("Site verified");
});

test("two rapid Add clicks send one create request", async () => {
  let resolveAdd: () => void = () => {};
  const onAdd = vi.fn().mockReturnValue(
    new Promise<void>((resolve) => {
      resolveAdd = resolve;
    }),
  );
  await mountDialog({ onAdd });
  await fill();
  await check();

  const add = button("Add site");
  await act(async () => {
    add.click();
    add.click();
  });
  expect(onAdd).toHaveBeenCalledTimes(1);

  resolveAdd();
  await flush(5);
  expect(onAdd).toHaveBeenCalledTimes(1);
});

test("each input points at its hint", async () => {
  await mountDialog();
  for (const input of [urlField(), idField(), secretField()]) {
    const hintId = input.getAttribute("aria-describedby");
    expect(hintId).toBeTruthy();
    expect(document.getElementById(hintId!)?.textContent?.trim()).toBeTruthy();
    // Empty is not yet invalid.
    expect(input.getAttribute("aria-invalid")).not.toBe("true");
  }
});
