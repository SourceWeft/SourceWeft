import {
  type PermissionMode,
  type StorageArea,
  readPermissionMode,
  setPermissionMode,
} from "./control-state";

/**
 * The approval-mode control (Issue #810): a choice of "ask" or "skip", with an
 * in-page confirmation before "skip" takes effect. The same control appears in
 * the settings page (two radios) and the side panel (a dropdown), so a page
 * passes in its own elements and this binds them. The mode is only ever written
 * here, from an extension page; nothing from the framed web app or a content
 * script reaches it.
 *
 * Picking "ask" writes it at once. Picking "skip" reveals the warning and does
 * nothing until the user confirms; cancelling reverts to the stored mode. The
 * confirmation is a page element, never `window.confirm`, which an extension
 * page cannot show reliably.
 */
export type ModeControlElements = (
  | { askRadio: HTMLInputElement; skipRadio: HTMLInputElement }
  /** Its options' values are the two modes. */
  | { select: HTMLSelectElement }
) & {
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
): { refresh: () => Promise<void>; cancel: () => void } {
  const { confirm, confirmButton, cancelButton } = elements;
  const { local } = deps;
  // While a skip confirmation is open, a background re-render must not clobber
  // the choice or hide the warning under the user.
  let confirming = false;

  const inputs =
    "select" in elements
      ? [elements.select]
      : [elements.askRadio, elements.skipRadio];
  /** What the user has just picked; nothing for a radio being unchecked. */
  const picked = (input: (typeof inputs)[number]): PermissionMode | null => {
    if ("select" in elements)
      return elements.select.value === "skip" ? "skip" : "ask";
    if (!(input as HTMLInputElement).checked) return null;
    return input === elements.skipRadio ? "skip" : "ask";
  };

  const show = (mode: PermissionMode) => {
    if ("select" in elements) elements.select.value = mode;
    else {
      elements.askRadio.checked = mode === "ask";
      elements.skipRadio.checked = mode === "skip";
    }
    confirm.hidden = true;
  };

  async function refresh() {
    if (confirming) return;
    const mode = await readPermissionMode(local);
    // "skip" may have been picked while the mode was being read.
    if (!confirming) show(mode);
  }

  /** Drop a confirmation that is still open, going back to the stored mode. */
  const cancel = () => {
    confirming = false;
    void refresh();
  };

  for (const input of inputs) {
    input.addEventListener("change", () => {
      const mode = picked(input);
      if (!mode) return;
      confirming = mode === "skip";
      confirm.hidden = !confirming;
      if (mode === "ask") void setPermissionMode(local, "ask");
    });
  }

  cancelButton.addEventListener("click", cancel);

  confirmButton.addEventListener("click", () => {
    confirming = false;
    confirm.hidden = true;
    void setPermissionMode(local, "skip");
  });

  return { refresh, cancel };
}
