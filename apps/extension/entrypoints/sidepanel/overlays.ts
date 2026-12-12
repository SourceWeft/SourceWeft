/**
 * `#ask` and `#status` cover the whole panel, but what is under them would
 * still take the keyboard. Call after showing or hiding either one.
 */
export function syncPanelBar() {
  const open = (id: string) => !document.getElementById(id)!.hidden;
  const covered = open("ask") || open("status");
  for (const id of ["panel-bar", "browser-connect", "panel-foot"])
    document.getElementById(id)!.inert = covered;
}
