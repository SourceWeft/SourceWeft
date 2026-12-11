import type { BrowserStateMessage } from "@sourceweft/contracts";

/**
 * Browser control as the framed app sees it (Issue #793): whether this browser
 * is paired, and a way to ask for it to be connected from the chat. The app
 * learns the device id only, never the credential; and it can only ask. The
 * pairing runs here, through Chrome's identity window and the account's own
 * confirmation, exactly as from the panel bar or the settings page. All-sites
 * access is never requested on the app's behalf: Chrome asks only on a click
 * in the extension's own page, so a missing grant is only reported, and the
 * panel bar offers to restore it.
 */
export type BrowserHostDeps = {
  readState(): Promise<{
    paired: boolean;
    access: boolean;
    deviceId: string | null;
  }>;
  /** `connectThisBrowser`; rejects when pairing does not finish. */
  connect(): Promise<void>;
  post(message: BrowserStateMessage): void;
};

export function createBrowserHost(deps: BrowserHostDeps) {
  let connecting = false;
  let failed = false;
  // One report at a time, so the app never hears an older state last.
  let reports: Promise<unknown> = Promise.resolve();

  const report = (): Promise<void> => {
    const next = reports.then(async () => {
      const { paired, access, deviceId } = await deps.readState();
      const head = {
        type: "sourceweft:browser-state" as const,
        version: 1 as const,
        access,
        connecting,
        failed,
      };
      deps.post(
        paired && deviceId
          ? { ...head, paired: true, deviceId }
          : { ...head, paired: false, deviceId: null },
      );
    });
    reports = next.catch(() => undefined);
    return next;
  };

  const requestConnect = async (): Promise<void> => {
    // Taken at once, so a request arriving meanwhile starts nothing.
    if (connecting) return;
    connecting = true;
    failed = false;
    try {
      if ((await deps.readState()).paired) return;
      await report();
      // The reason stays unlogged: it could quote the flow's address.
      await deps.connect().catch(() => {
        failed = true;
      });
    } finally {
      connecting = false;
      await report();
    }
  };

  return { report, requestConnect };
}
