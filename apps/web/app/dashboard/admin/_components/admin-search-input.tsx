"use client";

import * as React from "react";
import { Search } from "lucide-react";
import { Input } from "@sourceweft/ui-web/components/ui/input";

/** How long the search box waits after typing stops before it reloads. */
export const ADMIN_SEARCH_DEBOUNCE_MS = 300;

/** The search box above an admin list. */
export function AdminSearchInput({
  value,
  revision,
  label,
  placeholder,
  onChange,
}: {
  /** The search last asked for. */
  value: string;
  /**
   * The box takes `value` again, dropping what was typed, only when this
   * changes. It must change when the view came from elsewhere (back, a link)
   * and on every reset, including one while a search is not yet sent: a new
   * `value` alone does not move the box.
   */
  revision: number;
  label: string;
  placeholder: string;
  onChange: (query: string) => void;
}) {
  const [draft, setDraft] = React.useState(value);
  // Our own writes must not overwrite newer typing, so `value` alone is not
  // enough to take it.
  const [seenRevision, setSeenRevision] = React.useState(revision);
  if (revision !== seenRevision) {
    setSeenRevision(revision);
    setDraft(value);
  }

  React.useEffect(() => {
    const query = draft.trim();
    if (query === value) return;
    const handle = setTimeout(() => onChange(query), ADMIN_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [draft, value, onChange]);

  return (
    <div className="relative w-full max-w-sm sm:w-64">
      <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
      <Input
        aria-label={label}
        className="h-8 pl-8 text-sm"
        maxLength={200}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={placeholder}
        value={draft}
      />
    </div>
  );
}
