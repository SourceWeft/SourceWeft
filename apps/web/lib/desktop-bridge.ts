"use client";

import {
  getNativeBridge,
  nativeBridge,
  type DeepLinkPayload,
  type NativeEvent,
} from "./native-bridge";

type SourceWeftDesktopBridge = {
  isDesktop: true;
  invoke: <TResult = unknown>(
    command: string,
    args?: Record<string, unknown>,
  ) => Promise<TResult>;
  listen: <TPayload>(
    event: string,
    handler: (event: NativeEvent<TPayload>) => void,
  ) => Promise<() => Promise<void>>;
};

declare global {
  interface Window {
    __SOURCEWEFT_DESKTOP__?: SourceWeftDesktopBridge;
    __SOURCEWEFT_TITLEBAR_OVERLAY__?: boolean;
  }
}

export type DesktopInfo = {
  kind?: "desktop";
  isNative?: boolean;
  isDesktop: boolean;
  platform: string;
  arch: string;
  appName: string;
  appVersion: string;
  tauriVersion: string;
  updaterProtocolVersion?: number;
};

export type AutostartState = {
  enabled: boolean;
  requested: boolean;
  supported: boolean;
  reason?: string | null;
};

/** Why local execution is not ready yet. Mirrors the Rust `SetupCode` wire values. */
export type SandboxSetupCode =
  | "bundleMissing"
  | "bundleStale"
  | "bundleNewer"
  | "bundleInvalid"
  | "bwrapMissing"
  | "userNamespaceRestricted"
  | "sandboxFailed"
  | "installing"
  | "windowsNotInstalled"
  | "windowsSetupOutdated";

/** What the user can do about it. Mirrors the Rust `Remedy` wire values. */
export type SandboxRemedy =
  | "downloadRuntime"
  | "updateApp"
  | "reinstallPackage"
  | "privilegedSetup"
  | "elevatedSetup"
  | "none";

/**
 * Readiness of local sandboxed execution. Absent when no LocalHost is managed. macOS, Linux and
 * Windows report it, from the sandbox bundle's probe. `setupCommand` is present only for the
 * `privilegedSetup` remedy; `elevatedSetup` (Windows) is a button only, never a command.
 */
export type SandboxReadiness =
  | { state: "ready"; toolchainPath?: "loginShell" | "system" }
  | {
      state: "needsSetup";
      code: SandboxSetupCode;
      reason: string;
      remedy: SandboxRemedy;
      setupCommand?: string;
    }
  | { state: "unsupported" };

/**
 * The installed sandbox runtime next to this app. `updateAvailable` is true when the runtime
 * was installed by another app version and this version publishes its own. Mirrors the Rust
 * `RuntimeInfo`; absent on older builds.
 */
export type SandboxRuntimeInfo = {
  appVersion: string;
  installedAppVersion?: string;
  installedSrtVersion?: string;
  updateAvailable: boolean;
};

/** Native capability discovery only; does not authorize local execution. */
export type LocalHostStatus = {
  protocolVersion: number;
  platformSupported: boolean;
  storageInitialized: boolean;
  authenticatedDispatchAvailable: boolean;
  deviceId: string | null;
  connected: boolean;
  connectionError: string | null;
  readiness?: SandboxReadiness;
  runtime?: SandboxRuntimeInfo;
};

/**
 * Where automatic task folders are created on the computer the app runs on. Paths are in the
 * wire form (`/` separators on every platform). `defaultPath` is null when that computer has
 * no default location.
 */
export type TaskFolder = {
  path: string;
  defaultPath: string | null;
  isDefault: boolean;
};

/** What the native folder dialog rejects with when it is dismissed. Not an error to show. */
export const FOLDER_SELECTION_CANCELLED =
  "Folder selection cancelled or unavailable";

type DesktopListener<TPayload> = (payload: TPayload) => void;

function getBridge() {
  if (typeof window === "undefined") {
    return undefined;
  }

  if (window.__SOURCEWEFT_DESKTOP__) {
    return window.__SOURCEWEFT_DESKTOP__;
  }

  const native = getNativeBridge();
  if (native?.kind !== "desktop") {
    return undefined;
  }

  return {
    isDesktop: true,
    invoke: native.invoke,
    listen: native.listen,
  } satisfies SourceWeftDesktopBridge;
}

async function invokeDesktop<TResult>(
  command: string,
  args?: Record<string, unknown>,
) {
  const bridge = getBridge();
  if (!bridge) {
    throw new Error("SourceWeft desktop bridge is not available.");
  }

  try {
    return await bridge.invoke<TResult>(command, args);
  } catch (error) {
    // Tauri rejects Rust Result errors and IPC denials as strings.
    // Preserve that diagnosis instead of losing it at Error-only UI boundaries.
    if (typeof error === "string") throw new Error(error);
    throw error;
  }
}

async function listenDesktop<TPayload>(
  event: string,
  handler: DesktopListener<TPayload>,
) {
  const bridge = getBridge();
  if (!bridge) {
    return () => Promise.resolve();
  }

  return bridge.listen<TPayload>(event, (message) => handler(message.payload));
}

export const desktopBridge = {
  isAvailable() {
    return Boolean(
      (typeof window !== "undefined" && window.__SOURCEWEFT_DESKTOP__) ||
      nativeBridge.isAvailable("desktop"),
    );
  },
  info() {
    return invokeDesktop<DesktopInfo>("desktop_info");
  },
  titlebarAction(action: "drag" | "toggleMaximize") {
    return invokeDesktop<void>("desktop_titlebar_action", { action });
  },
  chooseLocalFolder(ticket: string, userId: string) {
    return invokeDesktop<{ id: string; name: string }>("choose_local_folder", {
      ticket,
      userId,
    });
  },
  /**
   * The task folder commands and `revealLocalDirectory` act only on the computer the app runs
   * on. A desktop build without them rejects the call.
   */
  getTaskFolder() {
    return invokeDesktop<TaskFolder>("get_task_folder");
  },
  /** Opens the native folder dialog and saves the choice. */
  chooseTaskFolder() {
    return invokeDesktop<TaskFolder>("choose_task_folder");
  },
  resetTaskFolder() {
    return invokeDesktop<TaskFolder>("reset_task_folder");
  },
  /** Asks the system file manager to show a directory the app works in. */
  revealLocalDirectory(path: string) {
    return invokeDesktop<void>("reveal_local_directory", { path });
  },
  localHostStatus() {
    return invokeDesktop<LocalHostStatus>("local_host_status");
  },
  /**
   * Downloads, verifies and installs the sandbox runtime. Resolves with the readiness after the
   * install. Call it through `installSandboxRuntime` in `sandbox-runtime-install.ts`, which
   * starts it automatically when the dashboard opens and keeps the page to one run at a time.
   */
  installSandboxRuntime() {
    return invokeDesktop<SandboxReadiness>("install_sandbox_runtime");
  },
  /**
   * Runs the one-time privileged setup through the system admin prompt: pkexec on a Linux
   * AppImage, UAC on Windows.
   */
  runSandboxPrivilegedSetup() {
    return invokeDesktop<void>("run_sandbox_privileged_setup");
  },
  authenticateLocalHost(ticket: string, userId: string) {
    return invokeDesktop<{
      needsProof?: boolean;
      deviceId?: string;
      proof?: string;
      expiresAt?: string;
      remoteEnabled?: boolean;
    }>("authenticate_local_host", { ticket, userId });
  },
  enableLocalHost(ticket: string) {
    return invokeDesktop<{
      deviceId: string | null;
      connected: boolean;
      error: string | null;
    }>("enable_local_host", { ticket });
  },
  chooseWorkingDirectory(ticket: string, userId: string) {
    return invokeDesktop<{ id: string; path: string; name: string }>(
      "choose_working_directory",
      { ticket, userId },
    );
  },
  disconnectLocalHost() {
    return invokeDesktop<void>("disconnect_local_host");
  },
  showMainWindow() {
    return invokeDesktop<void>("show_main_window");
  },
  getAutostart() {
    return invokeDesktop<AutostartState>("get_autostart");
  },
  setAutostart(enabled: boolean) {
    return invokeDesktop<AutostartState>("set_autostart", {
      input: { enabled },
    });
  },
  openExternalUrl(url: string) {
    return invokeDesktop<void>("open_external_url", { url });
  },
  /** Keeps the system tray's menu text in the locale the dashboard is
   * actually rendering (see `apps/desktop/src-tauri/src/tray_locale.rs`). */
  syncTrayLocale(locale: string) {
    return invokeDesktop<void>("sync_tray_locale", { locale });
  },
  onDeepLink(handler: DesktopListener<DeepLinkPayload>) {
    return listenDesktop("sourceweft:deep-link", handler);
  },
};

export type UpdatePreferences = {
  schemaVersion: number;
  channel: "stable" | "preview";
  autoCheck: boolean;
  autoDownload: boolean;
  snoozedUntil?: number;
};
export type DesktopUpdateState = {
  protocolVersion: number;
  revision: number;
  currentVersion: string;
  status: string;
  preferences: UpdatePreferences | null;
  candidateId: string | null;
  version: string | null;
  notes: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  lastChecked: number | null;
  error: string | null;
  operationId: string | null;
};
export const desktopUpdates = {
  state: () => invokeDesktop<DesktopUpdateState>("get_update_state"),
  check: () => invokeDesktop<void>("check_for_updates"),
  download: (candidateId: string) =>
    invokeDesktop<void>("download_update", { candidateId }),
  install: (candidateId: string) =>
    invokeDesktop<void>("install_update", { candidateId }),
  cancelDownload: (operationId: string) =>
    invokeDesktop<void>("cancel_update_download", { operationId }),
  cancelInstall: (operationId: string) =>
    invokeDesktop<void>("cancel_update_install", { operationId }),
  preferences: (
    value: Pick<UpdatePreferences, "channel" | "autoCheck" | "autoDownload">,
  ) => invokeDesktop<void>("set_update_preferences", value),
  snooze: (candidateId: string) =>
    invokeDesktop<void>("snooze_update", { candidateId }),
  saved: (operationId: string, error: string | null) =>
    invokeDesktop<void>("acknowledge_update_save", { operationId, error }),
  onState: (handler: DesktopListener<DesktopUpdateState>) =>
    listenDesktop("sourceweft:update", handler),
  onSave: (handler: DesktopListener<{ operationId: string }>) =>
    listenDesktop("sourceweft:update-save", handler),
};

export const desktopDownloads = {
  /** Runs when a file saved from any of the app's windows is finished or failed. */
  onFinished: (handler: DesktopListener<{ name: string; success: boolean }>) =>
    listenDesktop("sourceweft:download", handler),
};
