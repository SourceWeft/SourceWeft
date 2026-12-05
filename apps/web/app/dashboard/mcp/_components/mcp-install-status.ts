import type { WorkspaceMcpInstall } from "@sourceweft/contracts/mcp";

export function installStatusMeta(
  install: Pick<WorkspaceMcpInstall, "status" | "lastError">,
): {
  dotClass: string;
  statusKey: "error" | "disabled" | "failing" | "active";
} {
  if (install.status === "error") {
    return { dotClass: "bg-red-500", statusKey: "error" };
  }
  if (install.status === "disabled") {
    return { dotClass: "bg-muted-foreground/50", statusKey: "disabled" };
  }
  // Still selectable, but the last turn that used it could not reach it.
  if (install.lastError) {
    return { dotClass: "bg-amber-500", statusKey: "failing" };
  }
  return { dotClass: "bg-emerald-500", statusKey: "active" };
}
