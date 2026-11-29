import { getAuthErrorCode, getAuthErrorMessage } from "@better-auth-ui/core";

/**
 * The text to show for a Better Auth failure.
 *
 * Better Auth UI picks its copy from a fixed table of codes and otherwise from
 * the status, so the API's `ACCOUNT_SUSPENDED` refusal reads as a generic
 * "no permission" 403. That one code gets its own sentence here; everything else
 * stays with the library.
 */
export function resolveAuthErrorMessage(
  error: unknown,
  localization: Parameters<typeof getAuthErrorMessage>[1],
  suspendedMessage: string,
  mutationKey?: readonly unknown[],
) {
  if (getAuthErrorCode(error) === "ACCOUNT_SUSPENDED") {
    return suspendedMessage;
  }
  return getAuthErrorMessage(error, localization, mutationKey);
}
