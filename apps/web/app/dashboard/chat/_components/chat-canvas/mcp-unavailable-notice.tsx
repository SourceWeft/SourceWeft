import { Unplug } from "lucide-react";
import { useTranslations } from "next-intl";

/** Says which selected MCP servers a reply was written without. */
export function McpUnavailableNotice({ servers }: { servers: string[] }) {
  const t = useTranslations("dashboardChatCanvas");
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm text-muted-foreground"
    >
      <Unplug className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1 break-words">
        {t("mcpUnavailable.notice", { servers: servers.join(", ") })}
      </p>
    </div>
  );
}
