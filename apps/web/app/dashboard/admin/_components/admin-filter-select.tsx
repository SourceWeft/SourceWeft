"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sourceweft/ui-web/components/ui/select";

const ALL = "all";

/** One filter of an admin list; "All" is the absence of a value. */
export function AdminFilterSelect<Value extends string>({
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
  const t = useTranslations("dashboardAdmin");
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
        <SelectItem value={ALL}>{t("filterAll")}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
