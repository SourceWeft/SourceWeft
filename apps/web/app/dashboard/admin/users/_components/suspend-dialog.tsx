"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { AdminUserDetailResponse } from "@sourceweft/contracts";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@sourceweft/ui-web/components/ui/alert-dialog";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { Textarea } from "@sourceweft/ui-web/components/ui/textarea";

import {
  getAdminUser,
  suspendAdminUser,
  unsuspendAdminUser,
} from "../../../../../lib/admin-users";
import { errorMessage } from "../../../../../lib/skill-market-audit";
import { AdminError } from "../../_components/admin-ui";

/**
 * The button that suspends or restores one account, and the dialog that asks
 * first. Suspending needs a reason; restoring may carry one. A failure keeps the
 * dialog and what was typed, so the admin can try again. A suspend can fail
 * after the server recorded it, so the record behind the dialog is read again.
 */
export function SuspendDialog({
  userId,
  userLabel,
  suspended,
  paid,
  disabled,
  onDone,
}: {
  userId: string;
  userLabel: string;
  suspended: boolean;
  /** The account has a paid plan, which suspending does not cancel. */
  paid: boolean;
  /** Another change to the account is in flight. */
  disabled: boolean;
  /** The account's latest record. */
  onDone: (detail: AdminUserDetailResponse) => void;
}) {
  const t = useTranslations("dashboardAdminUsers.suspension");
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<{
    message: string;
    mayBeRecorded: boolean;
  } | null>(null);
  const fieldId = React.useId();
  const current = suspended ? "restore" : "suspend";
  // What the open dialog does. It stays put when a refetch changes the record.
  const [action, setAction] = React.useState<"suspend" | "restore">(current);
  const restoring = action === "restore";
  const trimmed = reason.trim();

  const changeOpen = (next: boolean) => {
    // Escape and Cancel can't close the dialog mid-request.
    if (pending) return;
    if (next) {
      setAction(current);
      setReason("");
      setError(null);
    }
    setOpen(next);
  };

  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      const detail = restoring
        ? await unsuspendAdminUser(userId, trimmed || undefined)
        : await suspendAdminUser(userId, trimmed);
      setOpen(false);
      onDone(detail);
    } catch (caught) {
      // A refusal (4xx) records nothing; anything else may have.
      const status = (caught as { status?: number } | null)?.status;
      const mayBeRecorded = !restoring && !(status && status < 500);
      setError({
        message: errorMessage(caught, t(`${action}.failed`)),
        mayBeRecorded,
      });
      if (mayBeRecorded) {
        // If this read fails too, the message above already says what may be.
        await getAdminUser(userId).then(onDone, () => {});
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <AlertDialog onOpenChange={changeOpen} open={open}>
      <AlertDialogTrigger asChild>
        <Button
          disabled={disabled}
          size="sm"
          variant={suspended ? "outline" : "destructive"}
        >
          {t(`${current}.open`)}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle>{t(`${action}.title`)}</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            {t(`${action}.description`, { email: userLabel })}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <ul className="min-w-0 list-disc space-y-1 pl-4 text-muted-foreground">
          <li>{t("afterRestore")}</li>
          {!restoring && paid ? <li>{t("paidNotice")}</li> : null}
        </ul>

        <div className="min-w-0 space-y-1.5">
          <label className="font-medium" htmlFor={fieldId}>
            {t(`${action}.reasonLabel`)}
          </label>
          <Textarea
            className="max-h-40 wrap-anywhere"
            disabled={pending}
            id={fieldId}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
            value={reason}
          />
        </div>

        {error ? (
          <AdminError className="min-w-0 wrap-anywhere">
            {error.message}
            {error.mayBeRecorded ? (
              <span className="mt-1 block">{t("suspend.mayBeRecorded")}</span>
            ) : null}
          </AdminError>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>
            {t("cancel")}
          </AlertDialogCancel>
          <Button
            disabled={pending || (!restoring && !trimmed)}
            onClick={() => void confirm()}
            type="button"
            variant={restoring ? "default" : "destructive"}
          >
            {pending ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t(pending ? `${action}.pending` : `${action}.confirm`)}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
