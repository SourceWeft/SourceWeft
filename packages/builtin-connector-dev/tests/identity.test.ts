import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { isDevError } from "../src/errors";
import { devCredentialIdentity, parseStoredCredential } from "../src/identity";

const cred = (username: string, secret = "ignored") => ({ username, secret });

test("the identity is sha256 of dev, a newline and the lower-cased username", () => {
  assert.equal(
    devCredentialIdentity({}, cred("Ben_1")),
    createHash("sha256").update("dev\nben_1").digest("hex"),
  );
  assert.match(devCredentialIdentity({}, cred("ben")), /^[0-9a-f]{64}$/);
});

test("two keys of one username in different case share an identity", () => {
  assert.equal(
    devCredentialIdentity({}, cred("Ben", "key-one")),
    devCredentialIdentity({}, cred("bEN", "key-two")),
  );
});

test("two usernames have different identities", () => {
  assert.notEqual(
    devCredentialIdentity({}, cred("ben")),
    devCredentialIdentity({}, cred("ada")),
  );
});

test("the identity does not contain the secret or the username", () => {
  const id = devCredentialIdentity({}, cred("ben", "SECRET-VALUE"));
  assert.ok(!id.includes("SECRET-VALUE"));
  assert.ok(!id.includes("ben"));
});

test("a bad username is rejected without echoing it", () => {
  for (const username of ["", "has space", "a-b", "x".repeat(31), "bén"]) {
    assert.throws(
      () => devCredentialIdentity({}, cred(username)),
      (error: unknown) => {
        assert.ok(isDevError(error));
        assert.equal(error.code, "BAD_CREDENTIALS");
        assert.ok(!error.message.includes(username) || username === "");
        return true;
      },
      JSON.stringify(username),
    );
  }
});

test("parseStoredCredential accepts exactly { username, secret }", () => {
  assert.deepEqual(
    parseStoredCredential(JSON.stringify({ username: "ben", secret: "k3y" })),
    { username: "ben", secret: "k3y" },
  );
});

test("parseStoredCredential rejects anything else with a fixed message", () => {
  const SECRET = "UNIQUE-SECRET-VALUE";
  const rejected: unknown[] = [
    "not json",
    "null",
    "[]",
    '"text"',
    {},
    { username: "ben" },
    { secret: SECRET },
    { username: "", secret: SECRET },
    { username: "ben", secret: "" },
    { username: 1, secret: SECRET },
    { username: "ben", secret: 1 },
    { username: "ben", secret: SECRET, extra: true },
    { username: "bad name", secret: SECRET },
    { username: "a-b", secret: SECRET },
    { username: "x".repeat(31), secret: SECRET },
  ];
  for (const value of rejected) {
    const token = typeof value === "string" ? value : JSON.stringify(value);
    assert.throws(
      () => parseStoredCredential(token),
      (error: unknown) => {
        assert.ok(isDevError(error));
        assert.equal(error.code, "BAD_CREDENTIALS");
        assert.ok(!error.message.includes(SECRET));
        assert.ok(!error.message.includes("bad name"));
        assert.equal(error.cause, undefined);
        return true;
      },
      token,
    );
  }
});
