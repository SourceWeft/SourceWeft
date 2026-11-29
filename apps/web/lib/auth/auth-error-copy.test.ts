import { defaultAuthLocale } from "@better-auth-ui/core";
import { describe, expect, it } from "vitest";

import { resolveAuthErrorMessage } from "./auth-error-copy";

const { localization } = defaultAuthLocale;
const SUSPENDED = "This account has been suspended.";

/** The shape Better Auth UI's mutations reject with: the response body under `error`. */
function refusal(code: string, status = 403) {
  return { status, error: { code, status, message: "server message" } };
}

describe("resolveAuthErrorMessage", () => {
  it("says the account is suspended instead of the generic 403 copy", () => {
    expect(
      resolveAuthErrorMessage(
        refusal("ACCOUNT_SUSPENDED"),
        localization,
        SUSPENDED,
      ),
    ).toBe(SUSPENDED);
  });

  it("leaves every other 403 to the library", () => {
    expect(
      resolveAuthErrorMessage(refusal("FORBIDDEN"), localization, SUSPENDED),
    ).toBe(localization.errors.permissionDenied);
  });

  it("leaves wrong credentials to the library", () => {
    expect(
      resolveAuthErrorMessage(
        refusal("INVALID_EMAIL_OR_PASSWORD", 401),
        localization,
        SUSPENDED,
      ),
    ).toBe(localization.errors.invalidCredentials);
  });
});
