import type {
  BROWSER_CLOSE_REVOKED,
  BrowserClientFrame,
  BrowserErrorCode,
  BrowserServerFrame,
} from "@sourceweft/contracts/browser";

/**
 * The extension's end of the browser gateway: one WebSocket that proves the
 * device credential, stays alive, runs each call once and reconnects until the
 * credential is refused. Nothing here logs.
 */
const CLOSE_REVOKED: typeof BROWSER_CLOSE_REVOKED = 4001;
const HEARTBEAT_MS = 5_000;
/** The server answers every heartbeat; this much silence means a dead link. */
const SILENCE_MS = 20_000;
const BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 60_000;
const MAX_CALL_MS = 180_000;
/** The gateway drops a larger frame together with the connection. */
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
/** Replies kept in memory for repeated ids; they can hold screenshots. */
const MAX_CACHED_CHARS = 16 * 1024 * 1024;
const MAX_CACHED_REPLIES = 100;

export type BrowserCall = Extract<BrowserServerFrame, { type: "call" }>;

export type Reply =
  | { ok: true; result?: Record<string, unknown> }
  | { ok: false; errorCode: BrowserErrorCode };

export type ConnectionStatus = "connecting" | "connected" | "revoked";

export type GatewaySocket = {
  send(data: string): void;
  close(code?: number): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
};

export type GatewayDeps = {
  url: string;
  isEnabled(): Promise<boolean>;
  readCredential(): Promise<{ token: string } | null>;
  clearCredential(token: string): Promise<void>;
  /** Records a call id; false if it was recorded before. */
  markStarted(id: string): Promise<boolean>;
  createSocket(url: string): GatewaySocket;
  onStatus?(status: ConnectionStatus): void;
  /** Run once each time the socket reaches `connected`; a call from the new
   * connection is not handed to `onCall` until this settles, so the on-connect
   * "once"-grant drop finishes before any call is checked. */
  onConnected?(): void | Promise<void>;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
  random(): number;
};

/** `signal` aborts on a cancel frame, a lost or closed socket, or when the call
 * has run its longest; its reason is the error code the call ends with. */
export type OnCall = (call: BrowserCall, signal: AbortSignal) => Promise<Reply>;

type Entry = {
  threadId: string;
  controller: AbortController;
  reply: Promise<Reply>;
  /** Length of the settled reply; 0 while running. */
  size: number;
};

type Link = { socket: GatewaySocket; heartbeat?: unknown; silence?: unknown };

function readFrame(data: unknown): BrowserServerFrame | null {
  try {
    const frame = JSON.parse(String(data)) as Record<string, unknown>;
    const text = (key: string) => typeof frame[key] === "string";
    const valid =
      frame.type === "connected" ||
      frame.type === "heartbeat" ||
      (frame.type === "cancel" && text("id")) ||
      (frame.type === "run_end" && text("threadId")) ||
      (frame.type === "call" &&
        text("id") &&
        text("threadId") &&
        text("action") &&
        typeof frame.args === "object" &&
        frame.args !== null &&
        typeof frame.deadline === "number");
    return valid ? (frame as BrowserServerFrame) : null;
  } catch {
    return null;
  }
}

export function connectGateway(
  deps: GatewayDeps,
  onCall: OnCall,
  onRunEnd: (threadId: string) => void,
): { close(): void; abortThread(threadId: string): void } {
  const calls = new Map<string, Entry>();
  let link: Link | null = null;
  let retryTimer: unknown;
  let attempt = 0;
  let closed = false;
  /** Resolves once the current connection's `onConnected` has finished; gates
   * call handling so no call is checked before the on-connect grant drop. */
  let ready: Promise<void> = Promise.resolve();

  const send = (to: Link, frame: BrowserClientFrame) => {
    if (link === to) to.socket.send(JSON.stringify(frame));
  };

  function trimCache() {
    let chars = 0;
    for (const entry of calls.values()) chars += entry.size;
    let count = calls.size;
    // Oldest first; an evicted id is still recorded as started.
    for (const [id, entry] of calls) {
      if (chars <= MAX_CACHED_CHARS && count <= MAX_CACHED_REPLIES) break;
      if (!entry.size) continue;
      calls.delete(id);
      chars -= entry.size;
      count -= 1;
    }
  }

  function start(call: BrowserCall): Entry {
    const controller = new AbortController();
    const { signal } = controller;
    const aborted = new Promise<Reply>((resolve) => {
      signal.addEventListener(
        "abort",
        () =>
          resolve({ ok: false, errorCode: signal.reason as BrowserErrorCode }),
        { once: true },
      );
    });
    // Counted from receipt, not from the server's epoch deadline: this clock
    // may be wrong. The server settles an expired call and sends cancel.
    const deadline = deps.setTimeout(
      () => controller.abort("TIMEOUT"),
      MAX_CALL_MS,
    );

    const run = async (): Promise<Reply> => {
      if (!(await deps.markStarted(call.id)))
        return { ok: false, errorCode: "OUTCOME_UNKNOWN" };
      if (signal.aborted) return aborted;
      // The on-connect grant drop must finish before this call is checked.
      await ready;
      if (signal.aborted) return aborted;
      return onCall(call, signal);
    };

    const entry: Entry = {
      threadId: call.threadId,
      controller,
      size: 0,
      reply: Promise.race([aborted, run()])
        .catch((): Reply => ({ ok: false, errorCode: "OUTCOME_UNKNOWN" }))
        .then((reply) => {
          deps.clearTimeout(deadline);
          let json = JSON.stringify({ type: "result", id: call.id, ...reply });
          if (new TextEncoder().encode(json).length >= MAX_FRAME_BYTES) {
            reply = { ok: false, errorCode: "RESULT_UNAVAILABLE" };
            json = JSON.stringify(reply);
          }
          entry.size = json.length;
          trimCache();
          return reply;
        }),
    };
    return entry;
  }

  function receiveCall(from: Link, call: BrowserCall) {
    send(from, { type: "accepted", id: call.id });
    let entry = calls.get(call.id);
    if (!entry) {
      entry = start(call);
      calls.set(call.id, entry);
    }
    void entry.reply.then((reply) =>
      send(from, { type: "result", id: call.id, ...reply }),
    );
  }

  function drop() {
    const old = link;
    if (!old) return;
    link = null;
    deps.clearTimeout(old.heartbeat);
    deps.clearTimeout(old.silence);
    old.socket.onopen = old.socket.onmessage = old.socket.onclose = null;
    old.socket.close(1000);
    for (const entry of calls.values())
      if (!entry.size) entry.controller.abort("OUTCOME_UNKNOWN");
  }

  function retry() {
    if (closed) return;
    // Half fixed, half jitter: never a tight loop, and browsers cut off
    // together do not come back together.
    const step = Math.min(MAX_BACKOFF_MS, BACKOFF_MS * 2 ** attempt);
    attempt += 1;
    retryTimer = deps.setTimeout(
      () => void connect(),
      step / 2 + (deps.random() * step) / 2,
    );
  }

  function lost() {
    deps.onStatus?.("connecting");
    drop();
    retry();
  }

  function beat(on: Link) {
    on.heartbeat = deps.setTimeout(() => {
      send(on, { type: "heartbeat" });
      beat(on);
    }, HEARTBEAT_MS);
  }

  function expectWord(on: Link) {
    deps.clearTimeout(on.silence);
    on.silence = deps.setTimeout(() => {
      if (link === on) lost();
    }, SILENCE_MS);
  }

  function open(token: string) {
    const current: Link = { socket: deps.createSocket(deps.url) };
    link = current;
    expectWord(current);
    current.socket.onopen = () => send(current, { type: "hello", token });
    current.socket.onmessage = (event) => {
      const frame = readFrame(event.data);
      if (!frame) return;
      expectWord(current);
      if (frame.type === "connected") {
        attempt = 0;
        deps.clearTimeout(current.heartbeat);
        beat(current);
        deps.onStatus?.("connected");
        ready = Promise.resolve(deps.onConnected?.()).catch(() => undefined);
      } else if (frame.type === "call") {
        receiveCall(current, frame);
      } else if (frame.type === "cancel") {
        calls.get(frame.id)?.controller.abort("CANCELLED");
      } else if (frame.type === "run_end") {
        for (const [id, entry] of calls)
          if (entry.size && entry.threadId === frame.threadId) calls.delete(id);
        onRunEnd(frame.threadId);
      }
    };
    current.socket.onclose = (event) => {
      if (event.code !== CLOSE_REVOKED) {
        lost();
        return;
      }
      closed = true;
      drop();
      deps.onStatus?.("revoked");
      // If this fails the credential is refused again on the next start.
      void deps.clearCredential(token).catch(() => undefined);
    };
  }

  async function connect() {
    try {
      // Asked before every attempt: no socket while browser control is off.
      const credential = (await deps.isEnabled())
        ? await deps.readCredential()
        : null;
      if (closed) return;
      if (!credential) return retry();
      deps.onStatus?.("connecting");
      open(credential.token);
    } catch {
      retry();
    }
  }

  void connect();
  return {
    close() {
      closed = true;
      deps.clearTimeout(retryTimer);
      drop();
    },
    /** A user stop: abort every running call of the thread at once, so a call
     * acting on a page or waiting on a permission window ends now. */
    abortThread(threadId: string) {
      for (const entry of calls.values())
        if (!entry.size && entry.threadId === threadId)
          entry.controller.abort("STOPPED_BY_USER");
    },
  };
}

/**
 * Keeps one gateway open exactly while one is wanted. `wanted` names the
 * credential to connect with, or null; a different name replaces the gateway.
 * The returned function is safe to call on every event that might change it.
 */
export function keepGateway(deps: {
  wanted(): Promise<string | null>;
  open(): { close(): void };
  keepAwake(on: boolean): Promise<void>;
}) {
  let current: { key: string; gateway: { close(): void } } | null = null;
  let queue: Promise<void> = Promise.resolve();
  const apply = async () => {
    const key = await deps.wanted();
    if (current && current.key !== key) {
      current.gateway.close();
      current = null;
    }
    if (key && !current) current = { key, gateway: deps.open() };
    await deps.keepAwake(key !== null);
  };
  return () => {
    const done = queue.then(apply);
    queue = done.catch(() => undefined);
    return done;
  };
}
