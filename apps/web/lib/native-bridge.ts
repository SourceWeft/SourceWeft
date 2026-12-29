"use client";

export type NativeHostKind = "desktop" | "mobile";

export type NativeEvent<TPayload> = {
  event: string;
  id: number;
  payload: TPayload;
};

export type NativeCapability =
  | "deepLink"
  | "desktopAutostart"
  | "desktopWindow"
  | "externalUrl"
  | "hostInfo"
  /** In-App Purchase. iOS app builds that have the plugin. */
  | "storePurchases";

export type SourceWeftNativeBridge = {
  kind: NativeHostKind;
  /** The operating system the app runs on. Absent in builds that predate it. */
  platform?: string;
  capabilities: NativeCapability[];
  invoke: <TResult = unknown>(
    command: string,
    args?: Record<string, unknown>,
  ) => Promise<TResult>;
  listen: <TPayload>(
    event: string,
    handler: (event: NativeEvent<TPayload>) => void,
  ) => Promise<() => Promise<void>>;
};

export type TauriInternals = {
  invoke?: <TResult = unknown>(
    command: string,
    args?: Record<string, unknown>,
  ) => Promise<TResult>;
  transformCallback?: <TPayload>(
    handler: (event: NativeEvent<TPayload>) => void,
  ) => number;
  unregisterCallback?: (callbackId: number) => void;
};

declare global {
  interface Window {
    __SOURCEWEFT_NATIVE__?: SourceWeftNativeBridge;
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export type NativeInfo = {
  kind: NativeHostKind;
  isNative: boolean;
  isDesktop?: boolean;
  isMobile?: boolean;
  platform: string;
  arch: string;
  appName: string;
  appVersion: string;
  tauriVersion: string;
};

export type DeepLinkPayload = {
  url: string;
};

/** What the iOS app's Sign in with Apple plugin returns. */
export type AppleSignInCredential = {
  identityToken: string;
  /** One-time code the API exchanges for the refresh token it revokes on account deletion. */
  authorizationCode?: string | null;
  givenName?: string | null;
  familyName?: string | null;
};

/** A product as the App Store offers it to this person. */
export type StoreProduct = {
  id: string;
  displayName: string;
  description: string;
  displayPrice: string;
  period?: { unit: string; value: number } | null;
};

export type StoreTransaction = {
  transactionId: string;
  originalTransactionId: string;
  productId: string;
  signedTransaction: string;
};

type NativeListener<TPayload> = (payload: TPayload) => void;

function hasCapability(
  bridge: SourceWeftNativeBridge | undefined,
  capability: NativeCapability,
) {
  return Boolean(bridge?.capabilities.includes(capability));
}

export function getNativeBridge() {
  if (typeof window === "undefined") {
    return undefined;
  }

  return window.__SOURCEWEFT_NATIVE__;
}

/**
 * The bridge of the app this page is shown in, whether the page is the app's
 * own window or a same-origin frame inside it. The mobile app opens pages
 * outside the dashboard in a sheet, which is such a frame, and the app injects
 * the bridge into its top window only.
 */
export function findHostNativeBridge(
  start: Window | undefined = typeof window === "undefined"
    ? undefined
    : window,
): SourceWeftNativeBridge | undefined {
  if (!start) {
    return undefined;
  }

  let frame: Window = start;
  for (let depth = 0; depth < 8; depth += 1) {
    try {
      const bridge = frame.__SOURCEWEFT_NATIVE__;
      if (bridge) {
        return bridge;
      }
    } catch {
      // A cross-origin frame: nothing above it is ours to read.
      return undefined;
    }
    if (frame.parent === frame) {
      return undefined;
    }
    frame = frame.parent;
  }
  return undefined;
}

function getTauriInvoke() {
  if (typeof window === "undefined") {
    return undefined;
  }

  return typeof window.__TAURI_INTERNALS__?.invoke === "function"
    ? window.__TAURI_INTERNALS__.invoke
    : undefined;
}

function resolveInfoKind(info: NativeInfo | undefined) {
  if (info?.kind === "mobile" || info?.isMobile === true) {
    return "mobile";
  }

  if (info?.kind === "desktop" || info?.isDesktop === true) {
    return "desktop";
  }

  return null;
}

function withTimeout<TResult>(promise: Promise<TResult>, timeoutMs: number) {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      window.setTimeout(() => {
        reject(new Error("Native host detection timed out."));
      }, timeoutMs);
    }),
  ]);
}

export async function detectNativeHostKind(): Promise<NativeHostKind | null> {
  const bridge = getNativeBridge();
  if (bridge) {
    return bridge.kind;
  }

  const invoke = getTauriInvoke();
  if (!invoke) {
    return null;
  }

  try {
    const info = await withTimeout(invoke<NativeInfo>("mobile_info"), 800);
    const kind = resolveInfoKind(info);
    if (kind === "mobile") {
      return kind;
    }
  } catch {
    // Absence of this command means this is not the mobile host.
  }

  try {
    const info = await withTimeout(invoke<NativeInfo>("desktop_info"), 800);
    const kind = resolveInfoKind(info);
    if (kind === "desktop") {
      return kind;
    }
  } catch {
    // Absence of this command means this is not the desktop host.
  }

  return null;
}

async function invokeNative<TResult>(
  command: string,
  args?: Record<string, unknown>,
) {
  const bridge = getNativeBridge();
  if (!bridge) {
    throw new Error("SourceWeft native bridge is not available.");
  }

  return bridge.invoke<TResult>(command, args);
}

async function listenNative<TPayload>(
  event: string,
  handler: NativeListener<TPayload>,
) {
  const bridge = getNativeBridge();
  if (!bridge) {
    return () => Promise.resolve();
  }

  return bridge.listen<TPayload>(event, (message) => handler(message.payload));
}

export const nativeBridge = {
  isAvailable(kind?: NativeHostKind) {
    const bridge = getNativeBridge();
    return Boolean(bridge && (!kind || bridge.kind === kind));
  },
  kind() {
    return getNativeBridge()?.kind ?? null;
  },
  hasCapability(capability: NativeCapability) {
    return hasCapability(getNativeBridge(), capability);
  },
  info() {
    const bridge = getNativeBridge();
    if (bridge?.kind === "mobile") {
      return invokeNative<NativeInfo>("mobile_info");
    }

    return invokeNative<NativeInfo>("desktop_info");
  },
  openExternalUrl(url: string) {
    return invokeNative<void>("open_external_url", { url });
  },
  onDeepLink(handler: NativeListener<DeepLinkPayload>) {
    return listenNative("sourceweft:deep-link", handler);
  },
  /**
   * Milliseconds from app start to now, the first time a page asks; null after
   * that, so only the launch is measured. Mobile app only.
   */
  takeLaunchElapsedMs() {
    return invokeNative<number | null>("take_launch_elapsed_ms");
  },
  /** Tells the mobile app whether a session exists, so its next launch opens the right page. */
  setSessionHint(signedIn: boolean) {
    return invokeNative<void>("set_session_hint", { signedIn });
  },
  /** Writes why a native sign-in failed to the device log. Mobile app only. */
  logSignInFailure(provider: string, reason: string) {
    return invokeNative<void>("log_sign_in_failure", { provider, reason });
  },
  /** Shows the system's Sign in with Apple sheet. iOS app only. */
  signInWithApple(hashedNonce: string) {
    return invokeNative<AppleSignInCredential>("plugin:apple-sign-in|sign_in", {
      payload: { hashedNonce },
    });
  },
  /** In-App Purchase; needs `storePurchases`. Failures reject with `{ code, message }`. */
  store: {
    products(productIds: string[]) {
      return invokeNative<{ products: StoreProduct[] }>(
        "plugin:store-purchases|products",
        { payload: { productIds } },
      );
    },
    /** Shows Apple's purchase sheet and answers when it closes. */
    purchase(productId: string, appAccountToken: string) {
      return invokeNative<{
        status: "purchased" | "pending" | "cancelled";
        transaction?: StoreTransaction | null;
      }>("plugin:store-purchases|purchase", {
        payload: { productId, appAccountToken },
      });
    },
    unfinished() {
      return invokeNative<{ transactions: StoreTransaction[] }>(
        "plugin:store-purchases|unfinished",
      );
    },
    /** Only after the server has the transaction on record. */
    finish(transactionId: string) {
      return invokeNative<{ finished: boolean }>(
        "plugin:store-purchases|finish",
        { payload: { transactionId } },
      );
    },
    /** Asks for the Apple password. */
    restore() {
      return invokeNative<{
        status: "restored" | "cancelled";
        transactions: StoreTransaction[];
      }>("plugin:store-purchases|restore");
    },
    manageSubscriptions() {
      return invokeNative<void>("plugin:store-purchases|manage_subscriptions");
    },
  },
};
