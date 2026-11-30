/**
 * A path on this origin. Control characters and backslashes are refused: the
 * URL parser drops or rewrites them, which can turn a path into "//host".
 */
export function isSafeRedirectPath(value: string) {
  return (
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !/[\\\p{Cc}]/u.test(value)
  );
}

/** A `redirectTo` value is followed only when it is a path on this origin. */
export function safeRedirectPath(redirectTo: string | null | undefined) {
  return redirectTo && isSafeRedirectPath(redirectTo)
    ? redirectTo
    : "/dashboard";
}
