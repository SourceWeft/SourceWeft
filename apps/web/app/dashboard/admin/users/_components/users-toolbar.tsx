"use client";

import * as React from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { planFamilySchema } from "@sourceweft/contracts";
import { Button } from "@sourceweft/ui-web/components/ui/button";

import type { AdminUsersView } from "../../../../../lib/admin-users-query";
import { AdminFilterSelect } from "../../_components/admin-filter-select";
import { AdminSearchInput } from "../../_components/admin-search-input";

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
  // A reset also drops a search still being typed, which `view` does not show.
  const [resets, setResets] = React.useState(0);
  const search = React.useCallback(
    (query: string) => onChange({ query }),
    [onChange],
  );

  const filtered = Boolean(
    view.query || view.status || view.verified || view.plan,
  );
  const reset = () => {
    setResets((count) => count + 1);
    onChange({
      query: "",
      status: undefined,
      verified: undefined,
      plan: undefined,
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <AdminSearchInput
        label={t("search")}
        onChange={search}
        placeholder={t("searchPlaceholder")}
        revision={revision + resets}
        value={view.query}
      />

      <AdminFilterSelect
        label={t("filters.status")}
        onChange={(status) => onChange({ status })}
        options={[
          { value: "active", label: t("filters.active") },
          { value: "suspended", label: t("filters.suspended") },
        ]}
        value={view.status}
      />
      <AdminFilterSelect
        label={t("filters.verification")}
        onChange={(verified) => onChange({ verified })}
        options={[
          { value: "true", label: t("filters.verified") },
          { value: "false", label: t("filters.unverified") },
        ]}
        value={view.verified}
      />
      {billingAvailable ? (
        <AdminFilterSelect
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
