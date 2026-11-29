/** A `redirectTo` value is followed only when it is a path on this origin. */
export function safeRedirectPath(redirectTo: string | null | undefined) {
  if (
    redirectTo &&
    redirectTo.startsWith("/") &&
    !redirectTo.startsWith("//") &&
    !redirectTo.includes("\\")
  ) {
    return redirectTo;
  }

  return "/dashboard";
}
