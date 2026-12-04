type TargetEnv = {
  VITE_WEB_BASE_URL?: string;
  VITE_API_BASE_URL?: string;
};

/** The deployment this build talks to. */
export function targets(env: TargetEnv) {
  const web = new URL(env.VITE_WEB_BASE_URL || "http://localhost:3000");
  const api = new URL(env.VITE_API_BASE_URL || "http://localhost:3001");
  return {
    appUrl: new URL("/dashboard", web).href,
    webOrigin: web.origin,
    apiOrigin: api.origin,
    // Both are needed: without permission for the API as well, the framed web
    // app's requests go out without the session cookie.
    hostPermissions: [
      ...new Set([web, api].map((url) => `${url.protocol}//${url.hostname}/*`)),
    ],
  };
}
