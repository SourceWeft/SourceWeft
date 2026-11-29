import { test, vi } from "vitest";

/**
 * The SSO error catalog and domain guard are imported statically by database
 * suites before they point DATABASE_URL at their own database. If either pulls
 * in `@sourceweft/db`, the pool binds to the shared database and the suites
 * collide.
 */
vi.mock("@sourceweft/db", () => {
  throw new Error("@sourceweft/db must not be loaded by this import");
});

test("the SSO error catalog and guard load without the database", async () => {
  await import("./errors");
  await import("./guard-plugin");
  // What the SAML suite also imports statically.
  await import("../../billing-host/bindings");
  await import("../../test/saml-fixture");
});
