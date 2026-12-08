import {
  type PermissionMode,
  type StorageArea,
  readPermissionMode,
  setPermissionMode,
} from "./control-state";

/**
 * The approval-mode control (Issue #810): two radios, "ask" and "skip", with an
 * in-page confirmation before "skip" takes effect. The same control appears in
 * the settings page and the side panel, so a page passes in its own elements
 * and this binds them. The mode is only ever written here, from an extension
 * page; nothing from the framed web app or a content script reaches it.
 *
 * Picking "ask" writes it at once. Picking "skip" reveals the warning and does
 * nothing until the user confirms; cancelling reverts to the stored mode. The
 * confirmation is a page element, never `window.confirm`, which an extension
 * page cannot show reliably.
 */
export type ModeControlElements = {
  askRadio: HTMLInputElement;
  skipRadio: HTMLInputElement;
  /** Holds the skip warning and its confirm/cancel buttons; hidden until the
   * user picks "skip". */
  confirm: HTMLElement;
  confirmButton: HTMLButtonElement;
  cancelButton: HTMLButtonElement;
};

export type ModeControlDeps = {
  /** The extension's own `chrome.storage.local`. */
  local: StorageArea;
};

export function bindModeControl(
  elements: ModeControlElements,
  deps: ModeControlDeps,
): { refresh: () => Promise<void> } {
  const { askRadio, skipRadio, confirm, confirmButton, cancelButton } =
    elements;
  const { local } = deps;
  // While a skip confirmation is open, a background re-render must not clobber
  // the radios or hide the warning under the user.
  let confirming = false;

  const show = (mode: PermissionMode) => {
    askRadio.checked = mode === "ask";
    skipRadio.checked = mode === "skip";
    confirm.hidden = true;
  };

  async function refresh() {
    if (confirming) return;
    show(await readPermissionMode(local));
  }

  askRadio.addEventListener("change", () => {
    if (!askRadio.checked) return;
    confirming = false;
    confirm.hidden = true;
    void setPermissionMode(local, "ask");
  });

  skipRadio.addEventListener("change", () => {
    if (!skipRadio.checked) return;
    confirming = true;
    confirm.hidden = false;
  });

  cancelButton.addEventListener("click", () => {
    confirming = false;
    void refresh();
  });

  confirmButton.addEventListener("click", () => {
    confirming = false;
    confirm.hidden = true;
    void setPermissionMode(local, "skip");
  });

  return { refresh };
}
