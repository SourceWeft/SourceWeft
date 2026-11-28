import { useRef, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { HttpClientError } from "@sourceweft/sdk";
import {
  Alert,
  AlertDescription,
} from "@sourceweft/ui-web/components/ui/alert";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { Checkbox } from "@sourceweft/ui-web/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@sourceweft/ui-web/components/ui/dialog";
import { Input } from "@sourceweft/ui-web/components/ui/input";
import { Label } from "@sourceweft/ui-web/components/ui/label";

import { getErrorMessage } from "../lib/errors";
import {
  BOOKSTACK_SITE_URL_MAX_LENGTH,
  BOOKSTACK_TOKEN_MAX_LENGTH,
  isAcceptableBookstackSiteUrl,
  isAcceptableBookstackTokenId,
  isAcceptableBookstackTokenSecret,
  normalizeBookstackSiteUrl,
} from "./bookstack-site-url";
import type {
  BookstackAddInput,
  BookstackCheckInput,
  BookstackCheckResult,
} from "./types";

const DEFAULT_NAME = "BookStack";

/** Readiness reasons that have their own copy (`READINESS_REASONS` in
 * packages/builtin-connector-bookstack/src/adapter-error.ts). Anything else
 * falls back to the generic not-ready copy. */
const BOOKSTACK_FAILURE_REASONS = [
  "reauth_required",
  "no_api_access",
  "not_a_bookstack_site",
  "blocked_endpoint",
  "config_invalid",
  "unreachable",
  "rate_limited",
] as const;

function hostOf(siteUrl: string) {
  try {
    return new URL(siteUrl).host;
  } catch {
    return siteUrl;
  }
}

type Checked = {
  siteUrl: string;
  tokenId: string;
  tokenSecret: string;
  result: BookstackCheckResult;
};

function AddBookstackForm({
  onAdd,
  onCheck,
  onOpenChange,
}: Pick<Parameters<typeof AddBookstackDialog>[0], "onAdd" | "onCheck"> & {
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("dashboardSourcesHub");
  const [siteUrl, setSiteUrl] = useState("");
  // The token id and secret are held only here, in local component state, and
  // are cleared after any submit or failure (below). Neither is lifted into a
  // query cache, the URL or storage, logged or rendered.
  const [tokenId, setTokenId] = useState("");
  const [tokenSecret, setTokenSecret] = useState("");
  const [name, setName] = useState(DEFAULT_NAME);
  // Scheduled reconciliation is opt-in: the connector only keeps syncing on a
  // schedule when the member asks.
  const [autoSync, setAutoSync] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  // Set synchronously on the first Add so a second click or submit in the same
  // tick cannot send another create before the disabled state renders.
  const addingRef = useRef(false);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [urlRejected, setUrlRejected] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [checkError, setCheckError] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  // Only the latest check may settle: an input edit or a newer check bumps it.
  const checkSeq = useRef(0);

  const trimmedUrl = siteUrl.trim();
  // A check only counts for the exact inputs it ran with.
  const result =
    checked &&
    checked.siteUrl === trimmedUrl &&
    checked.tokenId === tokenId &&
    checked.tokenSecret === tokenSecret
      ? checked.result
      : null;
  const urlInvalid =
    trimmedUrl !== "" && !isAcceptableBookstackSiteUrl(trimmedUrl);
  const tokenIdInvalid =
    tokenId !== "" && !isAcceptableBookstackTokenId(tokenId);
  const tokenSecretInvalid =
    tokenSecret !== "" && !isAcceptableBookstackTokenSecret(tokenSecret);
  const hasCheckInputs =
    trimmedUrl !== "" && tokenId !== "" && tokenSecret !== "";
  const canAdd = result?.ready === true && !isChecking && !isAdding;

  function invalidateCheck() {
    checkSeq.current += 1;
    setIsChecking(false);
    setUrlRejected(false);
    setFieldError(null);
    setCheckError(false);
    setAddError(null);
  }

  async function handleCheck() {
    setAddError(null);
    setCheckError(false);
    if (!isAcceptableBookstackSiteUrl(trimmedUrl)) {
      setUrlRejected(true);
      return;
    }
    setUrlRejected(false);
    if (!isAcceptableBookstackTokenId(tokenId)) {
      setFieldError(t("connectors.bookstack.dialog.invalidTokenId"));
      return;
    }
    if (!isAcceptableBookstackTokenSecret(tokenSecret)) {
      setFieldError(t("connectors.bookstack.dialog.invalidTokenSecret"));
      return;
    }
    setFieldError(null);
    const seq = (checkSeq.current += 1);
    const base = normalizeBookstackSiteUrl(trimmedUrl);
    const checkedId = tokenId;
    const checkedSecret = tokenSecret;
    setIsChecking(true);
    try {
      const next = await onCheck({
        siteUrl: base,
        tokenId: checkedId,
        tokenSecret: checkedSecret,
      } satisfies BookstackCheckInput);
      if (seq !== checkSeq.current) return;
      setChecked({
        siteUrl: trimmedUrl,
        tokenId: checkedId,
        tokenSecret: checkedSecret,
        result: next,
      });
    } catch {
      if (seq !== checkSeq.current) return;
      setChecked(null);
      setCheckError(true);
    } finally {
      if (seq === checkSeq.current) setIsChecking(false);
    }
  }

  async function handleAdd() {
    if (!result?.ready || addingRef.current) return;
    addingRef.current = true;
    setAddError(null);
    setIsAdding(true);
    try {
      const input: BookstackAddInput = {
        siteUrl: normalizeBookstackSiteUrl(trimmedUrl),
        tokenId,
        tokenSecret,
        name: name.trim() || DEFAULT_NAME,
        periodicIndexingEnabled: autoSync,
      };
      await onAdd(input);
      // The create succeeded; the dialog is closing, but drop the token and the
      // checked result from state immediately so neither lingers after submit.
      setTokenId("");
      setTokenSecret("");
      setChecked(null);
      onOpenChange(false);
    } catch (error) {
      // The create failed with the token already in flight: clear it so a retry
      // re-enters it deliberately and nothing is retained after a failure.
      setTokenId("");
      setTokenSecret("");
      setChecked(null);
      setAddError(addFailureText(error));
    } finally {
      addingRef.current = false;
      setIsAdding(false);
    }
  }

  function addFailureText(error: unknown): string {
    if (error instanceof HttpClientError) {
      if (error.code === "CONNECTOR_CREDENTIAL_NOT_ALLOWED") {
        return t("connectors.bookstack.dialog.credentialNotAllowed");
      }
      // One BookStack connector per site per workspace: the account identity is
      // the site, so a second one for the same site is refused with this code.
      if (error.code === "CONNECTOR_CREDENTIAL_ACCOUNT_EXISTS") {
        return t("connectors.bookstack.dialog.accountConflict");
      }
      if (error.code === "CONNECTOR_ALREADY_EXISTS") {
        return t("connectors.bookstack.dialog.nameConflict");
      }
    }
    return getErrorMessage(error, t("connectors.bookstack.dialog.addFailed"));
  }

  function failureText(reason: string) {
    if ((BOOKSTACK_FAILURE_REASONS as readonly string[]).includes(reason)) {
      return t(`connectors.bookstack.readiness.${reason}`);
    }
    return t("connectors.readinessNotReady");
  }

  const errorText = urlRejected
    ? t("connectors.bookstack.dialog.invalidUrl")
    : fieldError
      ? fieldError
      : checkError
        ? t("connectors.bookstack.dialog.checkFailed")
        : result && !result.ready
          ? failureText(result.reason)
          : addError;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("connectors.bookstack.dialog.title")}</DialogTitle>
        <DialogDescription>
          {t("connectors.bookstack.dialog.description")}
        </DialogDescription>
      </DialogHeader>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (canAdd) void handleAdd();
          else if (!isChecking && hasCheckInputs) void handleCheck();
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="add-bookstack-url">
            {t("connectors.bookstack.siteUrlLabel")}
          </Label>
          <Input
            aria-describedby="add-bookstack-url-hint"
            aria-invalid={urlInvalid}
            autoComplete="off"
            id="add-bookstack-url"
            inputMode="url"
            maxLength={BOOKSTACK_SITE_URL_MAX_LENGTH + 64}
            name="bookstackSiteUrl"
            onChange={(event) => {
              setSiteUrl(event.target.value);
              invalidateCheck();
            }}
            placeholder="https://wiki.example.com"
            type="url"
            value={siteUrl}
          />
          <p
            className="text-xs text-muted-foreground"
            id="add-bookstack-url-hint"
          >
            {t("connectors.bookstack.siteUrlHint")}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="add-bookstack-token-id">
            {t("connectors.bookstack.tokenIdLabel")}
          </Label>
          <Input
            aria-describedby="add-bookstack-token-id-hint"
            aria-invalid={tokenIdInvalid}
            autoComplete="off"
            id="add-bookstack-token-id"
            maxLength={BOOKSTACK_TOKEN_MAX_LENGTH}
            name="bookstackTokenId"
            onChange={(event) => {
              setTokenId(event.target.value);
              invalidateCheck();
            }}
            type="text"
            value={tokenId}
          />
          <p
            className="text-xs text-muted-foreground"
            id="add-bookstack-token-id-hint"
          >
            {t("connectors.bookstack.tokenIdHint")}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="add-bookstack-token-secret">
            {t("connectors.bookstack.tokenSecretLabel")}
          </Label>
          <Input
            aria-describedby="add-bookstack-token-secret-hint"
            aria-invalid={tokenSecretInvalid}
            autoComplete="new-password"
            id="add-bookstack-token-secret"
            maxLength={BOOKSTACK_TOKEN_MAX_LENGTH}
            name="bookstackTokenSecret"
            onChange={(event) => {
              setTokenSecret(event.target.value);
              invalidateCheck();
            }}
            type="password"
            value={tokenSecret}
          />
          <p
            className="text-xs text-muted-foreground"
            id="add-bookstack-token-secret-hint"
          >
            {t("connectors.bookstack.tokenSecretHint")}
          </p>
        </div>

        <p className="text-xs text-muted-foreground">
          {t("connectors.bookstack.accessNote")}
        </p>

        <div>
          <Button
            disabled={isChecking || isAdding || !hasCheckInputs}
            onClick={() => void handleCheck()}
            type="button"
            variant="outline"
          >
            {isChecking ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                {t("connectors.bookstack.dialog.checking")}
              </>
            ) : (
              t("connectors.bookstack.dialog.check")
            )}
          </Button>
        </div>

        {result?.ready ? (
          <>
            <div className="flex items-start gap-2 rounded-lg border bg-muted/35 p-3 text-sm">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium">
                  {t("connectors.bookstack.dialog.reachable")}
                </p>
                <p className="break-all text-xs text-muted-foreground">
                  {hostOf(trimmedUrl)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("connectors.bookstack.dialog.reachableHint")}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="add-bookstack-name">
                {t("connectors.bookstack.nameLabel")}
              </Label>
              <Input
                autoComplete="off"
                id="add-bookstack-name"
                maxLength={200}
                name="bookstackName"
                onChange={(event) => setName(event.target.value)}
                value={name}
              />
            </div>

            <div className="flex items-start gap-2">
              <Checkbox
                checked={autoSync}
                className="mt-0.5"
                id="add-bookstack-autosync"
                onCheckedChange={(value) => setAutoSync(value === true)}
              />
              <div className="space-y-0.5">
                <Label className="font-normal" htmlFor="add-bookstack-autosync">
                  {t("connectors.bookstack.dialog.autoSync")}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t("connectors.bookstack.dialog.autoSyncHint")}
                </p>
              </div>
            </div>
          </>
        ) : null}

        {errorText ? (
          <Alert variant="destructive">
            <AlertDescription>{errorText}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex justify-end gap-2">
          <Button
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("common.cancel")}
          </Button>
          <Button disabled={!canAdd} type="submit">
            {isAdding ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                {t("connectors.bookstack.dialog.add")}
              </>
            ) : (
              t("connectors.bookstack.dialog.add")
            )}
          </Button>
        </div>
      </form>
    </>
  );
}

/**
 * Presentational add dialog for a BookStack site (an `api_key` add mode): the
 * site address and the API token's id and secret from the member's BookStack
 * profile, a "Check connection" readiness check, then the name and schedule and
 * create. The parent supplies the check and create calls. The token lives only
 * in this component's local state and is cleared on submit, on failure and
 * whenever the dialog is reopened (a fresh form mounts per open); it is never
 * rendered, logged or placed in a cache, the URL or storage. The selection
 * (books, chapters, pages) is chosen after the connector exists, through the
 * shared picker; only pages the token's user can view are read.
 */
export function AddBookstackDialog({
  open,
  onOpenChange,
  onCheck,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCheck: (input: BookstackCheckInput) => Promise<BookstackCheckResult>;
  onAdd: (input: BookstackAddInput) => Promise<void>;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-lg">
        {/* Rendered inside the content so each open starts with a fresh form,
            and the token state is dropped when the dialog closes. */}
        <AddBookstackForm
          onAdd={onAdd}
          onCheck={onCheck}
          onOpenChange={onOpenChange}
        />
      </DialogContent>
    </Dialog>
  );
}
