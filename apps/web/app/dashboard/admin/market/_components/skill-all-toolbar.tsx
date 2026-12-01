"use client";

import * as React from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { skillMarketAdminStandingFilterSchema } from "@sourceweft/contracts";
import { Button } from "@sourceweft/ui-web/components/ui/button";

import {
  SKILL_FLAG_FILTERS,
  type AdminSkillsView,
} from "../../../../../lib/admin-skills-query";
import { AdminFilterSelect } from "../../_components/admin-filter-select";
import { AdminSearchInput } from "../../_components/admin-search-input";

/** The search box and filters above the skill list. */
export function SkillAllToolbar({
  view,
  revision,
  onChange,
}: {
  /** The view last asked for, which may be ahead of the address. */
  view: AdminSkillsView;
  /** Changes when the view came from elsewhere (back, a link). */
  revision: number;
  onChange: (change: Partial<AdminSkillsView>) => void;
}) {
  const t = useTranslations("dashboardSkillsMarketAdmin.all");
  // A reset also drops a search still being typed, which `view` does not show.
  const [resets, setResets] = React.useState(0);
  const search = React.useCallback(
    (query: string) => onChange({ query }),
    [onChange],
  );

  const filtered = Boolean(
    view.query || view.standing || SKILL_FLAG_FILTERS.some((key) => view[key]),
  );
  const reset = () => {
    setResets((count) => count + 1);
    onChange({
      query: "",
      standing: undefined,
      featured: undefined,
      verified: undefined,
      claimed: undefined,
      flagged: undefined,
      reported: undefined,
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <AdminSearchInput
        label={t("searchLabel")}
        onChange={search}
        placeholder={t("searchPlaceholder")}
        revision={revision + resets}
        value={view.query}
      />

      <AdminFilterSelect
        label={t("standingLabel")}
        onChange={(standing) => onChange({ standing })}
        options={skillMarketAdminStandingFilterSchema.options.map((value) => ({
          value,
          label: t(`standing.${value}`),
        }))}
        value={view.standing}
      />
      {SKILL_FLAG_FILTERS.map((key) => (
        <AdminFilterSelect
          key={key}
          label={t(`flags.${key}`)}
          onChange={(value) => onChange({ [key]: value })}
          options={[
            { value: "true", label: t("tri.yes") },
            { value: "false", label: t("tri.no") },
          ]}
          value={view[key]}
        />
      ))}

      {filtered ? (
        <Button onClick={reset} size="sm" type="button" variant="ghost">
          {t("reset")}
          <X aria-hidden className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}
