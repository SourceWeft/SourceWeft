import { sanitizeClientErrorMessage } from "./client-error-message";
import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";

import { cn } from "@sourceweft/ui-web/lib/utils";
import { useBillingAvailable } from "@/lib/billing-edition/capabilities";
import { usePurchasesAllowed } from "@/lib/native-host";

type Translate = ReturnType<typeof useTranslations>;

export type ChatErrorNoticeProps = {
  /** Optional bold heading, e.g. "Message failed". */
  title?: string;
  /** Primary error message. */
  message: string;
  /** Optional secondary code/detail line. */
  code?: string | null;
  /**
   * Compact treatment for inline/nested error surfaces (tool cards, pipelines).
   * Default is the full run-level banner treatment.
   */
  compact?: boolean;
  className?: string;
};

/**
 * The error code of a run refused because the payer has no credits left
 * (the backend's `BillingAdmissionError`). The notice words it itself and
 * points at billing; the code line would add nothing a person can use.
 */
export const OUT_OF_CREDITS_CODE = "BILLING_ADMISSION_DENIED";

export function formatChatErrorMessage(
  message: string,
  code: string | null | undefined,
  t: Translate,
) {
  if (code === OUT_OF_CREDITS_CODE) {
    return t("errors.outOfCredits");
  }
  const codePrefix = code ? `${code}:` : null;
  const withoutCode =
    codePrefix && message.startsWith(codePrefix)
      ? message.slice(codePrefix.length).trimStart()
      : message;
  return (sanitizeClientErrorMessage(withoutCode, t) ?? withoutCode).replace(
    /Provider returned invalid structured output(?: \(length=\d+, sha256=[a-f0-9]{64}\))?/giu,
    t("errors.invalidStructuredContent"),
  );
}

/**
 * The single, canonical error surface for the chat thread. Every red error
 * message in the conversation (run failure, tool failure, sandbox failure,
 * pipeline failure) should render through this component so the icon,
 * `destructive` color token, and layout stay consistent.
 */
export function ChatErrorNotice({
  title,
  message,
  code,
  compact = false,
  className,
}: ChatErrorNoticeProps) {
  const t = useTranslations("dashboardChatCanvas");
  const displayMessage = formatChatErrorMessage(message, code, t);
  const outOfCredits = code === OUT_OF_CREDITS_CODE;
  const billingAvailable = useBillingAvailable();
  const purchasesAllowed = usePurchasesAllowed();

  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-lg border border-destructive/30 text-destructive",
        compact
          ? "bg-destructive/5 p-2 text-xs"
          : "bg-destructive/10 px-3 py-2 text-sm",
        className,
      )}
      role="alert"
    >
      <AlertTriangle
        className={cn("mt-0.5 shrink-0", compact ? "size-3.5" : "size-4")}
      />
      <div className={cn("min-w-0", compact ? "space-y-0.5" : "space-y-1")}>
        {title ? <p className="font-medium">{title}</p> : null}
        <p className="whitespace-pre-wrap break-words text-destructive/90">
          {displayMessage}
        </p>
        {outOfCredits && billingAvailable && purchasesAllowed ? (
          <p>
            <Link
              className="font-medium underline underline-offset-2"
              data-chat-billing
              href="/dashboard/billing"
            >
              {t("errors.outOfCreditsAction")}
            </Link>
          </p>
        ) : null}
        {code && !outOfCredits ? (
          <p
            className={cn(
              "text-destructive/70",
              compact ? undefined : "text-xs",
            )}
          >
            {code}
          </p>
        ) : null}
      </div>
    </div>
  );
}
