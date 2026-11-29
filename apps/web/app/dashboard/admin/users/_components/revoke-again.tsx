"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { AdminUserDetailResponse } from "@sourceweft/contracts";
import { Button } from "@sourceweft/ui-web/components/ui/button";

import { suspendAdminUser } from "../../../../../lib/admin-users";
import { errorMessage } from "../../../../../lib/skill-market-audit";
import { AdminError } from "../../_components/admin-ui";

/**
 * Suspending an already suspended account again: the server keeps the original
 * record, writes no new event, and re-runs the revocation. This finishes one
 * that failed partway.
 */
export function RevokeAgain({
  userId,
  reason,
  pending,
  onPendingChange,
  onDone,
}: {
  userId: string;
  /** The recorded reason; the request needs one and the server keeps its own. */
  reason: string;
  pending: boolean;
  onPendingChange: (pending: boolean) => void;
  onDone: (detail: AdminUserDetailResponse) => void;
}) {
  const t = useTranslations("dashboardAdminUsers.suspension.revoke");
  const [result, setResult] = React.useState<
    { done: true } | { done: false; message: string } | null
  >(null);

  const revoke = async () => {
    onPendingChange(true);
    setResult(null);
    try {
      onDone(await suspendAdminUser(userId, reason));
      setResult({ done: true });
    } catch (caught) {
      setResult({ done: false, message: errorMessage(caught, t("failed")) });
    } finally {
      onPendingChange(false);
    }
  };

  return (
    <div className="space-y-2 border-t border-destructive/20 pt-2">
      <p className="text-muted-foreground">{t("hint")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={pending}
          onClick={() => void revoke()}
          size="sm"
          type="button"
          variant="outline"
        >
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t(pending ? "pending" : "open")}
        </Button>
        <span className="text-muted-foreground" role="status">
          {result?.done ? t("done") : null}
        </span>
      </div>
      {result && !result.done ? (
        <AdminError className="wrap-anywhere">{result.message}</AdminError>
      ) : null}
    </div>
  );
}
