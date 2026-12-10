/**
 * `#ask` and `#status` cover the whole panel, but the bar under them would
 * still take the keyboard. Call after showing or hiding either one.
 */
export function syncPanelBar() {
  const open = (id: string) => !document.getElementById(id)!.hidden;
  document.getElementById("panel-bar")!.inert = open("ask") || open("status");
}
