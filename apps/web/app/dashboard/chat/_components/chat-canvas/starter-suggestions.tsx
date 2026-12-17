import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { Suggestion } from "@sourceweft/ui-web/components/ai-elements/suggestion";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { STARTER_SUGGESTION_KEYS } from "./empty-state-intro";

/** What an empty chat offers to start with. */
export function StarterSuggestions({
  addSourceDisabled = false,
  hasSelectedSources,
  onAddSource,
  onSelect,
}: {
  addSourceDisabled?: boolean;
  hasSelectedSources: boolean;
  onAddSource: () => void;
  onSelect: (content: string) => void;
}) {
  const t = useTranslations("dashboardChatCanvas");
  const keys = hasSelectedSources
    ? STARTER_SUGGESTION_KEYS.withSources
    : STARTER_SUGGESTION_KEYS.withoutSources;
  return (
    <>
      {hasSelectedSources ? null : (
        <Button
          disabled={addSourceDisabled}
          onClick={onAddSource}
          size="sm"
          type="button"
        >
          <Plus className="size-4" />
          {t("emptyState.addSource")}
        </Button>
      )}
      <div className="flex w-full flex-wrap items-start gap-2 pt-2">
        {keys.map((key) => (
          <Suggestion
            // A suggestion that wraps on a narrow screen stays flush left
            // like the single-line ones; the button default centres it.
            className="h-auto max-w-full justify-start rounded-full border-border/70 bg-background px-4 py-2 text-left text-sm text-muted-foreground whitespace-normal hover:bg-muted hover:text-foreground"
            key={key}
            onClick={onSelect}
            suggestion={t(key)}
            variant="outline"
          />
        ))}
      </div>
    </>
  );
}
