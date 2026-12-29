/**
 * What the extension remembers about browser control. What must survive the
 * worker or a restart (the credential, the paired account, the user's site
 * lists, the permission mode) is in `storage.local`; what ends with the browser
 * session (the controlled tabs, each thread's active run and the user's stops)
 * is in `storage.session`. Page content is stored in neither.
 */
export type StorageArea = {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
};

export type Credential = { id: string; userId: string; token: string };

/** A tab the agent may act on. A handed-over tab has no thread until used.
 * `kind` is `"agent"` for a tab the agent opened or `"handoff"` for one handed
 * over; `usedAt` is when it was last acted on, for keeping the latest at run end. */
export type ControlledTab = {
  tabId: number;
  threadId: string | null;
  kind: string;
  usedAt?: number;
};

export const CREDENTIAL_KEY = "browserCredential";
export const STATUS_KEY = "browserConnection";
/** Each thread's stopped run, by thread (`storage.session`). */
const STOPPED_RUNS_KEY = "browserStoppedRuns";
/** How browser control treats new sites: "skip" (default) or "ask". */
const MODE_KEY = "browserPermissionMode";
const TABS_KEY = "browserControlledTabs";
const STARTED_KEY = "browserStartedCalls";
const ALLOWED_KEY = "browserAllowedSites";
export const BLOCKED_KEY = "browserBlockedSites";
/** Origins allowed once, by thread. */
const ONCE_KEY = "browserOnceSites";
/** The runId each thread's active run is on; absent means no active run. */
const THREAD_RUNS_KEY = "browserThreadRuns";
/** The account this browser was last paired to, kept across a disconnect. */
const LAST_USER_KEY = "browserLastUserId";
/** Far more than a session makes; it only bounds the list. */
const STARTED_LIMIT = 500;

async function read<T>(area: StorageArea, key: string): Promise<T | undefined> {
  return (await area.get(key))[key] as T | undefined;
}

export const saveControlledTabs = (
  session: StorageArea,
  tabs: ControlledTab[],
) => session.set({ [TABS_KEY]: tabs });

export async function readControlledTabs(
  session: StorageArea,
): Promise<ControlledTab[]> {
  return (await read<ControlledTab[]>(session, TABS_KEY)) ?? [];
}

/** One serialized change to the controlled-tab records. */
export const updateControlledTabs = (
  session: StorageArea,
  next: (tabs: ControlledTab[]) => ControlledTab[],
) => change<ControlledTab[]>(session, TABS_KEY, (tabs) => next(tabs ?? []));

export async function readCredential(
  local: StorageArea,
): Promise<Credential | null> {
  return (await read<Credential>(local, CREDENTIAL_KEY)) ?? null;
}

/** Also records the mode the browser connects under, see `readPermissionMode`. */
export async function saveCredential(
  local: StorageArea,
  credential: Credential,
) {
  const mode = await readPermissionMode(local);
  await local.set({ [CREDENTIAL_KEY]: credential, [MODE_KEY]: mode });
}

/** With a token, removes only that credential: a newer pairing stays. */
export async function clearCredential(local: StorageArea, token?: string) {
  if (token && (await readCredential(local))?.token !== token) return;
  await local.remove(CREDENTIAL_KEY);
}

/** The user's own lists: origins always allowed, hosts blocked. */
export async function readSiteLists(local: StorageArea) {
  return {
    allowed: (await read<string[]>(local, ALLOWED_KEY)) ?? [],
    blocked: (await read<string[]>(local, BLOCKED_KEY)) ?? [],
  };
}

/** One change at a time, so that two made together are both kept. */
let siteWrites: Promise<unknown> = Promise.resolve();
function change<T>(
  area: StorageArea,
  key: string,
  next: (value: T | undefined) => T,
): Promise<void> {
  const done = siteWrites.then(async () =>
    area.set({ [key]: next(await read<T>(area, key)) }),
  );
  siteWrites = done.catch(() => undefined);
  return done;
}

const added = (list: string[] = [], item: string) =>
  list.includes(item) ? list : [...list, item];
const dropped = (list: string[] = [], item: string) =>
  list.filter((entry) => entry !== item);

export const allowSite = (local: StorageArea, origin: string) =>
  change<string[]>(local, ALLOWED_KEY, (list) => added(list, origin));

export const removeAllowedSite = (local: StorageArea, origin: string) =>
  change<string[]>(local, ALLOWED_KEY, (list) => dropped(list, origin));

export const blockSite = (local: StorageArea, host: string) =>
  change<string[]>(local, BLOCKED_KEY, (list) => added(list, host));

export const unblockSite = (local: StorageArea, host: string) =>
  change<string[]>(local, BLOCKED_KEY, (list) => dropped(list, host));

type OnceSites = Record<string, string[]>;

export async function readOnceSites(session: StorageArea, threadId: string) {
  return (await read<OnceSites>(session, ONCE_KEY))?.[threadId] ?? [];
}

export const allowSiteOnce = (
  session: StorageArea,
  threadId: string,
  origin: string,
) =>
  change<OnceSites>(session, ONCE_KEY, (all) => ({
    ...all,
    [threadId]: added(all?.[threadId], origin),
  }));

export const dropOnceSites = (session: StorageArea, threadId: string) =>
  change<OnceSites>(session, ONCE_KEY, (all) => {
    const { [threadId]: _, ...rest } = all ?? {};
    return rest;
  });

/** Drop every thread's "once" grants. `run_end` travels only on a live socket,
 * so a lost connection must fail closed: grants are cleared whenever the gateway
 * (re)connects, on disconnect, and when all-sites access is taken back. */
export const dropAllOnceSites = (session: StorageArea) =>
  change<OnceSites>(session, ONCE_KEY, () => ({}));

/** A call id is `<runId>:<toolCallId>`; the runId is the part before the colon. */
export function runIdOf(callId: string): string {
  const colon = callId.indexOf(":");
  return colon === -1 ? callId : callId.slice(0, colon);
}

type ThreadRuns = Record<string, string>;

/**
 * Note that a call arrived for a thread under `runId`. A thread's active run
 * starts at its first call and lasts until `run_end`; this record is in
 * `storage.session` so a close knows whether a run is live. A call whose runId
 * differs from the thread's previous one begins a new run, so that thread's
 * "once" grants are dropped first — a lost `run_end` cannot leak a grant into
 * the next run.
 */
export async function noteCall(
  session: StorageArea,
  threadId: string,
  runId: string,
): Promise<void> {
  const runs = (await read<ThreadRuns>(session, THREAD_RUNS_KEY)) ?? {};
  if (runs[threadId] === runId) return;
  await dropOnceSites(session, threadId);
  await change<ThreadRuns>(session, THREAD_RUNS_KEY, (all) => ({
    ...(all ?? {}),
    [threadId]: runId,
  }));
}

/** Whether a thread has a live run (a call since its last `run_end`). */
export async function hasActiveRun(
  session: StorageArea,
  threadId: string,
): Promise<boolean> {
  const runs = (await read<ThreadRuns>(session, THREAD_RUNS_KEY)) ?? {};
  return threadId in runs;
}

/** End a thread's active run (at `run_end`). */
export const clearThreadRun = (session: StorageArea, threadId: string) =>
  change<ThreadRuns>(session, THREAD_RUNS_KEY, (all) => {
    const { [threadId]: _drop, ...rest } = all ?? {};
    return rest;
  });

/** Forget every active run (when browser control ends). */
export const clearThreadRuns = (session: StorageArea) =>
  change<ThreadRuns>(session, THREAD_RUNS_KEY, () => ({}));

/**
 * Record that the user stopped this thread's current run. A stop lasts only for
 * that run: a later call under the same runId is still refused, but the first
 * call of the next run (a new runId) is allowed. With no active run there is
 * nothing to stop, so nothing is recorded.
 */
export async function addStoppedThread(
  session: StorageArea,
  threadId: string,
): Promise<void> {
  const runs = (await read<ThreadRuns>(session, THREAD_RUNS_KEY)) ?? {};
  const run = runs[threadId];
  if (run === undefined) return;
  await change<ThreadRuns>(session, STOPPED_RUNS_KEY, (all) => ({
    ...(all ?? {}),
    [threadId]: run,
  }));
}

/**
 * Whether the user's stop still covers this thread's active run. True only
 * while the stopped runId equals the thread's current active run, so a tool
 * confirmation that pauses and resumes the same run stays stopped, while the
 * next run clears it. A cleared or absent run is not stopped.
 */
export async function isThreadStopped(
  session: StorageArea,
  threadId: string,
): Promise<boolean> {
  const stopped = (await read<ThreadRuns>(session, STOPPED_RUNS_KEY)) ?? {};
  const run = stopped[threadId];
  if (run === undefined) return false;
  const runs = (await read<ThreadRuns>(session, THREAD_RUNS_KEY)) ?? {};
  return runs[threadId] === run;
}

/**
 * Record the account this browser is now paired to. Switching to a different
 * account clears the always-allow list so one account's grants never carry to
 * another; the block list, the approval mode and stopped threads stay. Kept
 * across a disconnect, which removes the credential, so a later re-pair can
 * still see the change.
 */
export async function reconcilePairedUser(
  local: StorageArea,
  userId: string,
): Promise<void> {
  const previous = await read<string>(local, LAST_USER_KEY);
  if (previous !== undefined && previous !== userId)
    await change<string[]>(local, ALLOWED_KEY, () => []);
  await local.set({ [LAST_USER_KEY]: userId });
}

export type PermissionMode = "ask" | "skip";

/**
 * How browser control treats new sites: "skip" (the default) allows any site
 * that is not blocked without asking; "ask" opens the per-site question. Written
 * only from the extension's own pages, and kept across a disconnect or an
 * account switch, so a choice to be asked is never undone.
 *
 * A connected browser with no recorded mode was connected when the default was
 * "ask" and its user was told so, so it keeps asking.
 */
export async function readPermissionMode(
  local: StorageArea,
): Promise<PermissionMode> {
  const mode = await read<PermissionMode>(local, MODE_KEY);
  if (mode !== undefined) return mode === "skip" ? "skip" : "ask";
  return (await readCredential(local)) ? "ask" : "skip";
}

export const setPermissionMode = (local: StorageArea, mode: PermissionMode) =>
  local.set({ [MODE_KEY]: mode });

/**
 * One-time cleanup of pre-#810 control state, run at worker start. A browser
 * the user had switched off (`browserEnabled === false`) loses its credential,
 * so switching the feature off once is not silently undone by the upgrade that
 * removes the switch; then both retired keys go.
 */
export async function migrateControlState(local: StorageArea): Promise<void> {
  if ((await read(local, "browserEnabled")) === false)
    await local.remove(CREDENTIAL_KEY);
  await local.remove("browserEnabled");
  await local.remove("browserStoppedThreads");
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
