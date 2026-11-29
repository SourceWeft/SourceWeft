"use client";

import * as React from "react";
import { Search, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { planFamilySchema } from "@sourceweft/contracts";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { Input } from "@sourceweft/ui-web/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sourceweft/ui-web/components/ui/select";

import type { AdminUsersView } from "../../../../../lib/admin-users-query";

/** How long the search box waits after typing stops before it reloads. */
export const USERS_SEARCH_DEBOUNCE_MS = 300;

const ALL = "all";

/** The search box and filters above the user list. */
export function UsersToolbar({
  view,
  revision,
  billingAvailable,
  onChange,
}: {
  /** The view last asked for, which may be ahead of the address. */
  view: AdminUsersView;
  /** Changes when the view came from elsewhere (back, a link). */
  revision: number;
  billingAvailable: boolean;
  onChange: (change: Partial<AdminUsersView>) => void;
}) {
  const t = useTranslations("dashboardAdminUsers");
  const [draft, setDraft] = React.useState(view.query);
  // The box takes a search that came from elsewhere; our own writes must not
  // overwrite newer typing.
  const [seenRevision, setSeenRevision] = React.useState(revision);
  if (revision !== seenRevision) {
    setSeenRevision(revision);
    setDraft(view.query);
  }

  React.useEffect(() => {
    const query = draft.trim();
    if (query === view.query) return;
    const handle = setTimeout(
      () => onChange({ query }),
      USERS_SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(handle);
  }, [draft, view.query, onChange]);

  const filtered = Boolean(
    view.query || view.status || view.verified || view.plan,
  );
  const reset = () => {
    setDraft("");
    onChange({
      query: "",
      status: undefined,
      verified: undefined,
      plan: undefined,
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative w-full max-w-sm sm:w-64">
        <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
        <Input
          aria-label={t("search")}
          className="h-8 pl-8 text-sm"
          maxLength={200}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t("searchPlaceholder")}
          value={draft}
        />
      </div>

      <FilterSelect
        label={t("filters.status")}
        onChange={(status) => onChange({ status })}
        options={[
          { value: "active", label: t("filters.active") },
          { value: "suspended", label: t("filters.suspended") },
        ]}
        value={view.status}
      />
      <FilterSelect
        label={t("filters.verification")}
        onChange={(verified) => onChange({ verified })}
        options={[
          { value: "true", label: t("filters.verified") },
          { value: "false", label: t("filters.unverified") },
        ]}
        value={view.verified}
      />
      {billingAvailable ? (
        <FilterSelect
          label={t("filters.plan")}
          onChange={(plan) => onChange({ plan })}
          options={planFamilySchema.options.map((family) => ({
            value: family,
            label: t(`detail.plans.${family}`),
          }))}
          value={view.plan}
        />
      ) : null}

      {filtered ? (
        <Button onClick={reset} size="sm" type="button" variant="ghost">
          {t("filters.reset")}
          <X aria-hidden className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}

/** One filter; "All" is the absence of a value. */
function FilterSelect<Value extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: Value | undefined;
  options: { value: Value; label: string }[];
  onChange: (value: Value | undefined) => void;
}) {
  const t = useTranslations("dashboardAdminUsers");
  // A combobox is not named by its content, so point at both parts.
  const labelId = React.useId();
  const valueId = React.useId();
  return (
    <Select
      onValueChange={(next) =>
        onChange(options.find((option) => option.value === next)?.value)
      }
      value={value ?? ALL}
    >
      <SelectTrigger aria-labelledby={`${labelId} ${valueId}`}>
        <span className="text-muted-foreground" id={labelId}>
          {label}
        </span>
        <SelectValue id={valueId} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{t("filters.all")}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
