type SessionFetch = (
  url: string,
  init: { credentials: "include" },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * Whether the web app has a signed-in user, asked the way the app asks. The
 * side panel only offers to connect the browser once there is one.
 */
export async function isSignedIn(
  fetch: SessionFetch,
  webOrigin: string,
): Promise<boolean> {
  try {
    const response = await fetch(`${webOrigin}/api/auth/get-session`, {
      credentials: "include",
    });
    if (!response.ok) return false;
    const session = (await response.json()) as { user?: unknown } | null;
    return Boolean(session?.user);
  } catch {
    return false;
  }
}
