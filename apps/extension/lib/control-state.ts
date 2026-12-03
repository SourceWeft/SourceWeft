/**
 * What the extension remembers about browser control. What must survive the
 * worker or a restart (on, the credential, stopped threads) is in
 * `storage.local`; what ends with the browser session is in `storage.session`.
 * Page content is stored in neither.
 */
export type StorageArea = {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
};

export type Credential = { id: string; userId: string; token: string };

/** A tab the agent may act on. A handed-over tab has no thread until used. */
export type ControlledTab = {
  tabId: number;
  threadId: string | null;
  kind: string;
};

export type ControlState = {
  enabled: boolean;
  stoppedThreads: Set<string>;
  controlledTabs: ControlledTab[];
};

export const ENABLED_KEY = "browserEnabled";
export const CREDENTIAL_KEY = "browserCredential";
export const STATUS_KEY = "browserConnection";
const STOPPED_KEY = "browserStoppedThreads";
const TABS_KEY = "browserControlledTabs";
const STARTED_KEY = "browserStartedCalls";
/** Far more than a session makes; it only bounds the list. */
const STARTED_LIMIT = 500;

async function read<T>(area: StorageArea, key: string): Promise<T | undefined> {
  return (await area.get(key))[key] as T | undefined;
}

export async function isEnabled(local: StorageArea) {
  return (await read(local, ENABLED_KEY)) === true;
}

export const setEnabled = (local: StorageArea, enabled: boolean) =>
  local.set({ [ENABLED_KEY]: enabled });

export async function loadControlState(areas: {
  local: StorageArea;
  session: StorageArea;
}): Promise<ControlState> {
  return {
    enabled: await isEnabled(areas.local),
    stoppedThreads: new Set(await read<string[]>(areas.local, STOPPED_KEY)),
    controlledTabs:
      (await read<ControlledTab[]>(areas.session, TABS_KEY)) ?? [],
  };
}

export const saveStoppedThreads = (local: StorageArea, threads: Set<string>) =>
  local.set({ [STOPPED_KEY]: [...threads] });

export const saveControlledTabs = (
  session: StorageArea,
  tabs: ControlledTab[],
) => session.set({ [TABS_KEY]: tabs });

export async function readCredential(
  local: StorageArea,
): Promise<Credential | null> {
  return (await read<Credential>(local, CREDENTIAL_KEY)) ?? null;
}

export const saveCredential = (local: StorageArea, credential: Credential) =>
  local.set({ [CREDENTIAL_KEY]: credential });

/** With a token, removes only that credential: a newer pairing stays. */
export async function clearCredential(local: StorageArea, token?: string) {
  if (token && (await readCredential(local))?.token !== token) return;
  await local.remove(CREDENTIAL_KEY);
}

/**
 * Records that a call id was started, so that it is not run a second time after
 * the worker lost its reply. Resolves false when it was already recorded.
 */
export function createStartedCalls(session: StorageArea) {
  let queue: Promise<unknown> = Promise.resolve();
  return (id: string): Promise<boolean> => {
    const claim = queue.then(async () => {
      const ids = (await read<string[]>(session, STARTED_KEY)) ?? [];
      if (ids.includes(id)) return false;
      await session.set({
        [STARTED_KEY]: [...ids, id].slice(-STARTED_LIMIT),
      });
      return true;
    });
    queue = claim.catch(() => undefined);
    return claim;
  };
}
