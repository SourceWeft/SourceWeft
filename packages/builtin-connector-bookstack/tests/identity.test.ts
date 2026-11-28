import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { BookstackError } from "../src/errors";
import {
  bookstackCredentialIdentity,
  parseStoredCredential,
} from "../src/identity";
import {
  DEFAULT_TOKEN_ID,
  DEFAULT_TOKEN_SECRET,
} from "./helpers/fake-bookstack";

const ID = DEFAULT_TOKEN_ID;
const SECRET = DEFAULT_TOKEN_SECRET;
const stored = (value: unknown) => JSON.stringify(value);

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof BookstackError, String(error));
    return error.code;
  }
  assert.fail("expected a BookstackError");
}

test("the stored credential yields the token id and secret", () => {
  assert.deepEqual(
    parseStoredCredential(stored({ username: ID, secret: SECRET })),
    { tokenId: ID, tokenSecret: SECRET },
  );
});

test("a malformed stored credential is BAD_CREDENTIALS, never echoed", () => {
  const bad: string[] = [
    "not json",
    "null",
    "[]",
    stored("string"),
    stored({}),
    // Both fields are required and must be non-empty strings.
    stored({ secret: SECRET }),
    stored({ username: ID }),
    stored({ username: "", secret: SECRET }),
    stored({ username: ID, secret: "" }),
    stored({ username: 1, secret: SECRET }),
    stored({ username: ID, secret: 1 }),
    stored({ username: null, secret: SECRET }),
    stored({ username: ID, secret: SECRET, extra: "x" }),
    stored({ username: ID, secret: "has space" }),
    stored({ username: "has space", secret: SECRET }),
    stored({ username: ID, secret: "new\nline" }),
    stored({ username: ID, secret: "ünïcode" }),
    stored({ username: ID, secret: "k".repeat(257) }),
    stored({ username: "i".repeat(257), secret: SECRET }),
    // The header joins the two with a colon, so the id may not contain one.
    stored({ username: "a:b", secret: SECRET }),
  ];
  for (const token of bad) {
    try {
      parseStoredCredential(token);
      assert.fail(`accepted ${token}`);
    } catch (error) {
      assert.ok(error instanceof BookstackError, String(error));
      assert.equal(error.code, "BAD_CREDENTIALS");
      assert.ok(!error.message.includes("space"));
      assert.ok(!error.message.includes(SECRET));
      assert.equal(error.cause, undefined);
    }
  }
});

test("the credential identity follows the site, not the token", () => {
  const config = (siteUrl: string) => ({ siteUrl, items: [] });
  const a = bookstackCredentialIdentity(config("https://docs.example"), {
    username: ID,
    secret: SECRET,
  });
  assert.match(a, /^[0-9a-f]{64}$/);
  // A rotated token (new id and secret) keeps the account.
  assert.equal(
    bookstackCredentialIdentity(config("https://docs.example"), {
      username: "otherTokenId",
      secret: "otherTokenSecret",
    }),
    a,
  );
  // The normalised site base is what counts: case and a trailing slash do not.
  assert.equal(
    bookstackCredentialIdentity(config("https://DOCS.example/"), {
      username: ID,
      secret: SECRET,
    }),
    a,
  );
  // Another host or another subfolder is another account.
  const other = bookstackCredentialIdentity(config("https://other.example"), {
    username: ID,
    secret: SECRET,
  });
  const folder = bookstackCredentialIdentity(
    config("https://docs.example/wiki"),
    { username: ID, secret: SECRET },
  );
  assert.notEqual(other, a);
  assert.notEqual(folder, a);
  assert.notEqual(folder, other);
  // The selection is not part of it.
  assert.equal(
    bookstackCredentialIdentity(
      { siteUrl: "https://docs.example", items: [{ id: "book:1" }] },
      { username: ID, secret: SECRET },
    ),
    a,
  );
  // Never contains the token.
  assert.ok(!a.includes(ID));
  assert.ok(!a.includes(SECRET));
});

test("the credential identity needs a valid site address", () => {
  const credential = { username: ID, secret: SECRET };
  for (const siteUrl of [
    undefined,
    "",
    "http://docs.example",
    "https://localhost",
    "https://127.0.0.1",
    42,
  ]) {
    assert.equal(
      codeOf(() => bookstackCredentialIdentity({ siteUrl }, credential)),
      "SITE_URL_INVALID",
    );
  }
});

test("the credential identity refuses a credential without its id or secret", () => {
  for (const credential of [
    { username: "", secret: SECRET },
    { username: ID, secret: "" },
    { username: undefined, secret: SECRET },
    { username: ID, secret: undefined },
    undefined,
  ]) {
    assert.equal(
      codeOf(() =>
        bookstackCredentialIdentity(
          { siteUrl: "https://docs.example", items: [] },
          credential as unknown as { username: string; secret: string },
        ),
      ),
      "BAD_CREDENTIALS",
    );
  }
});

test("the credential identity is the sha256 of the product tag and the site base", () => {
  const credential = { username: ID, secret: SECRET };
  const identity = bookstackCredentialIdentity(
    { siteUrl: "https://docs.example", items: [] },
    credential,
  );
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  assert.equal(identity, sha("bookstack\nhttps://docs.example"));
  // A golden value, so a change of the derivation cannot slip through.
  assert.equal(
    identity,
    "042379e59c6ba205ea448ffc2f3c874099140ccbd1eb3a1af2301bfffc43f769",
  );
  // Another connector's tag on the same site is another identity.
  assert.notEqual(identity, sha("ghost\nhttps://docs.example"));
});
