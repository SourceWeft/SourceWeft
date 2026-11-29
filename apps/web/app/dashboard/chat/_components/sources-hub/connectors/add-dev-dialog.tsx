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
import {
  RadioGroup,
  RadioGroupItem,
} from "@sourceweft/ui-web/components/ui/radio-group";
import { Switch } from "@sourceweft/ui-web/components/ui/switch";

import { getErrorMessage } from "../lib/errors";
import {
  DEV_API_KEY_MAX_LENGTH,
  DEV_USERNAME_MAX_LENGTH,
  devSourceItem,
  isAcceptableDevApiKey,
  isAcceptableDevUsername,
  parseDevSourceName,
} from "./dev-account";
import type { DevAddInput, DevCheckInput, DevCheckResult } from "./types";

const DEFAULT_NAME = "DEV Community";
const SOURCE_MAX_LENGTH = 200;

/** Readiness reasons that have their own copy (`READINESS_REASONS` in
 * packages/builtin-connector-dev/src/adapter-error.ts). Anything else falls
 * back to the generic not-ready copy. */
const DEV_FAILURE_REASONS = [
  "config_invalid",
  "unreachable",
  "reauth_required",
  "not_found",
  "blocked_endpoint",
  "rate_limited",
] as const;

type SourceKind = "user" | "org";

type Checked = {
  account: boolean;
  kind: SourceKind;
  source: string;
  username: string;
  secret: string;
  result: DevCheckResult;
};

function AddDevForm({
  onAdd,
  onCheck,
  onOpenChange,
}: Pick<Parameters<typeof AddDevDialog>[0], "onAdd" | "onCheck"> & {
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("dashboardSourcesHub");
  // Off: the public connector reads the published articles of the users and
  // organizations chosen below, with no credential. On: the member's own DEV
  // API key (the `dev_account` connector).
  const [account, setAccount] = useState(false);
  const [kind, setKind] = useState<SourceKind>("user");
  const [source, setSource] = useState("");
  const [username, setUsername] = useState("");
  // The API key is held only here, in local component state, and is cleared
  // after any submit or failure (below). It is never lifted into a query cache,
  // the URL or storage, never logged, and never rendered.
  const [secret, setSecret] = useState("");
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
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [checkError, setCheckError] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  // Only the latest check may settle: an input edit or a newer check bumps it.
  const checkSeq = useRef(0);

  const trimmedSource = source.trim();
  const trimmedUsername = username.trim();
  // A check only counts for the exact inputs it ran with.
  const result =
    checked &&
    checked.account === account &&
    (account
      ? checked.username === trimmedUsername && checked.secret === secret
      : checked.kind === kind && checked.source === trimmedSource)
      ? checked.result
      : null;
  const hasCheckInputs = account
    ? trimmedUsername !== "" && secret !== ""
    : trimmedSource !== "";
  const canAdd = result?.ready === true && !isChecking && !isAdding;

  function invalidateCheck() {
    checkSeq.current += 1;
    setIsChecking(false);
    setFieldError(null);
    setCheckError(false);
    setAddError(null);
  }

  // The selection beyond the first user or organization is chosen after the
  // connector exists, through the shared picker. The account choice creates
  // with an empty selection, which means all the member's published articles.
  function buildInput(): DevCheckInput | null {
    if (account) {
      return {
        access: "account",
        credential: { username: trimmedUsername, secret },
      };
    }
    const sourceName = parseDevSourceName(trimmedSource);
    return sourceName === null
      ? null
      : { access: "public", items: [devSourceItem(kind, sourceName)] };
  }

  async function handleCheck() {
    setAddError(null);
    setCheckError(false);
    if (account) {
      if (!isAcceptableDevUsername(trimmedUsername)) {
        setFieldError(t("connectors.dev.dialog.invalidUsername"));
        return;
      }
      if (!isAcceptableDevApiKey(secret)) {
        setFieldError(t("connectors.dev.dialog.apiKeyRequired"));
        return;
      }
    }
    const input = buildInput();
    if (input === null) {
      setFieldError(t("connectors.dev.dialog.invalidSource"));
      return;
    }
    setFieldError(null);
    const seq = (checkSeq.current += 1);
    const checkedSecret = secret;
    setIsChecking(true);
    try {
      const next = await onCheck(input);
      if (seq !== checkSeq.current) return;
      setChecked({
        account,
        kind,
        source: trimmedSource,
        username: trimmedUsername,
        secret: checkedSecret,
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
    const input = buildInput();
    if (input === null) return;
    addingRef.current = true;
    setAddError(null);
    setIsAdding(true);
    try {
      const request: DevAddInput = {
        ...input,
        name: name.trim() || DEFAULT_NAME,
        periodicIndexingEnabled: autoSync,
      };
      await onAdd(request);
      // The create succeeded; the dialog is closing, but drop the key and the
      // checked result from state immediately so neither lingers after the submit.
      setSecret("");
      setChecked(null);
      onOpenChange(false);
    } catch (error) {
      // The create failed with the key already in flight: clear it so a retry
      // re-enters it deliberately and nothing is retained after a failure.
      setSecret("");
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
        return t("connectors.dev.dialog.credentialNotAllowed");
      }
      if (error.code === "CONNECTOR_CREDENTIAL_ACCOUNT_EXISTS") {
        return t("connectors.dev.dialog.accountConflict");
      }
      if (error.code === "CONNECTOR_ALREADY_EXISTS") {
        return t("connectors.dev.dialog.nameConflict");
      }
    }
    return getErrorMessage(error, t("connectors.dev.dialog.addFailed"));
  }

  function failureText(reason: string) {
    if ((DEV_FAILURE_REASONS as readonly string[]).includes(reason)) {
      return t(`connectors.dev.readiness.${reason}`);
    }
    return t("connectors.readinessNotReady");
  }

  const errorText = fieldError
    ? fieldError
    : checkError
      ? t("connectors.dev.dialog.checkFailed")
      : result && !result.ready
        ? failureText(result.reason)
        : addError;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("connectors.dev.dialog.title")}</DialogTitle>
        <DialogDescription>
          {t("connectors.dev.dialog.description")}
        </DialogDescription>
      </DialogHeader>
      {/* The fields are checked by this component with translated messages; the
          native `pattern` constraint stays as a hint for browsers and assistive
          tech but must not block a submit on a stray space. */}
      <form
        className="space-y-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (canAdd) void handleAdd();
          else if (!isChecking && hasCheckInputs) void handleCheck();
        }}
      >
        <div className="flex items-start justify-between gap-3 rounded-md border border-border px-3 py-2">
          <div className="space-y-0.5">
            <Label className="font-medium" htmlFor="add-dev-account">
              {t("connectors.dev.accountSwitchLabel")}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t("connectors.dev.accountSwitchHint")}
            </p>
          </div>
          <Switch
            checked={account}
            className="mt-0.5"
            id="add-dev-account"
            onCheckedChange={(value) => {
              setAccount(value);
              // Turning the account off drops the typed key and any check that
              // carried it, so a hidden field never keeps a secret in state.
              if (!value) {
                setSecret("");
                setChecked(null);
              }
              invalidateCheck();
            }}
          />
        </div>

        {account ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="add-dev-username">
                  {t("connectors.dev.usernameLabel")}
                </Label>
                <Input
                  autoComplete="off"
                  id="add-dev-username"
                  maxLength={DEV_USERNAME_MAX_LENGTH + 32}
                  name="devUsername"
                  onChange={(event) => {
                    setUsername(event.target.value);
                    invalidateCheck();
                  }}
                  pattern="^[A-Za-z0-9_]{1,30}$"
                  value={username}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="add-dev-api-key">
                  {t("connectors.dev.apiKeyLabel")}
                </Label>
                <Input
                  autoComplete="new-password"
                  id="add-dev-api-key"
                  maxLength={DEV_API_KEY_MAX_LENGTH}
                  name="devApiKey"
                  onChange={(event) => {
                    setSecret(event.target.value);
                    invalidateCheck();
                  }}
                  type="password"
                  value={secret}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("connectors.dev.apiKeyHint")}
            </p>
          </>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor="add-dev-source">
              {t("connectors.dev.sourceLabel")}
            </Label>
            <RadioGroup
              aria-label={t("connectors.dev.sourceKindLabel")}
              className="flex gap-4"
              onValueChange={(value) => {
                setKind(value === "org" ? "org" : "user");
                invalidateCheck();
              }}
              value={kind}
            >
              {(["user", "org"] as const).map((option) => (
                <label
                  className="flex cursor-pointer items-center gap-2 text-xs"
                  htmlFor={`add-dev-kind-${option}`}
                  key={option}
                >
                  <RadioGroupItem
                    id={`add-dev-kind-${option}`}
                    value={option}
                  />
                  {option === "user"
                    ? t("connectors.dev.kindUser")
                    : t("connectors.dev.kindOrg")}
                </label>
              ))}
            </RadioGroup>
            <Input
              aria-describedby="add-dev-source-hint"
              autoComplete="off"
              id="add-dev-source"
              maxLength={SOURCE_MAX_LENGTH}
              name="devSource"
              onChange={(event) => {
                setSource(event.target.value);
                invalidateCheck();
              }}
              placeholder="ben"
              value={source}
            />
            <p
              className="text-xs text-muted-foreground"
              id="add-dev-source-hint"
            >
              {t("connectors.dev.sourceHint")}
            </p>
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          {t("connectors.dev.scopeNote")}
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
                {t("connectors.dev.dialog.checking")}
              </>
            ) : (
              t("connectors.dev.dialog.check")
            )}
          </Button>
        </div>

        {result?.ready ? (
          <>
            <div className="flex items-start gap-2 rounded-lg border bg-muted/35 p-3 text-sm">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium">
                  {t("connectors.dev.dialog.reachable")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("connectors.dev.dialog.reachableHint")}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="add-dev-name">
                {t("connectors.dev.nameLabel")}
              </Label>
              <Input
                autoComplete="off"
                id="add-dev-name"
                maxLength={200}
                name="devName"
                onChange={(event) => setName(event.target.value)}
                value={name}
              />
            </div>

            <div className="flex items-start gap-2">
              <Checkbox
                checked={autoSync}
                className="mt-0.5"
                id="add-dev-autosync"
                onCheckedChange={(value) => setAutoSync(value === true)}
              />
              <div className="space-y-0.5">
                <Label className="font-normal" htmlFor="add-dev-autosync">
                  {t("connectors.dev.dialog.autoSync")}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t("connectors.dev.dialog.autoSyncHint")}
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
                {t("connectors.dev.dialog.add")}
              </>
            ) : (
              t("connectors.dev.dialog.add")
            )}
          </Button>
        </div>
      </form>
    </>
  );
}

/**
 * Presentational add dialog for DEV Community (`api_key` add mode, told apart
 * by catalog id). With "Use my DEV account" off it creates the public `dev`
 * connector: the first user or organization to read is named here, because the
 * public type cannot be saved with an empty selection (an empty list would mean
 * all of dev.to), and more users, organizations and single articles are added
 * afterwards in the shared picker. With it on it creates `dev_account` with the
 * member's API key (a username and key, cleared after submit and on failure,
 * never rendered, logged or put in a URL, cache or storage) and an empty
 * selection, which means all their published articles. Either way a "Check"
 * readiness step comes first, then the name and schedule and create.
 */
export function AddDevDialog({
  open,
  onOpenChange,
  onCheck,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCheck: (input: DevCheckInput) => Promise<DevCheckResult>;
  onAdd: (input: DevAddInput) => Promise<void>;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-lg">
        {/* Rendered inside the content so each open starts with a fresh form,
            and the API key state is dropped when the dialog closes. */}
        <AddDevForm
          onAdd={onAdd}
          onCheck={onCheck}
          onOpenChange={onOpenChange}
        />
      </DialogContent>
    </Dialog>
  );
}
