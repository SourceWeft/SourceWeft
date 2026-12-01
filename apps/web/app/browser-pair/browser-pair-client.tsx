"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { browserPairingRequestSchema } from "@sourceweft/contracts/browser";
import { HttpClientError } from "@sourceweft/sdk";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@sourceweft/ui-web/components/ui/card";
import { Logo } from "@sourceweft/ui-web/logo";

import { authClient } from "../../lib/auth-client";
import { browserDevicesClient } from "../../lib/sdk";

/**
 * The confirmation the extension opens as
 * `/browser-pair?challenge=&state=&name=`. Nothing happens without the click,
 * and where the code goes is decided by the server: from the address bar this
 * page only passes `state` back.
 */
export function BrowserPairClient() {
  const t = useTranslations("browserPair");
  const router = useRouter();
  const params = useSearchParams();
  const session = authClient.useSession();
  const [status, setStatus] = useState<"idle" | "connecting" | "cancelled">(
    "idle",
  );
  const [failed, setFailed] = useState(false);

  const request = browserPairingRequestSchema.safeParse({
    challenge: params.get("challenge"),
    name: params.get("name"),
  });
  const state = params.get("state");
  const valid = request.success && Boolean(state) && state!.length <= 512;
  const email = session.data?.user?.email;
  const signedOut = !session.isPending && !session.error && !session.data?.user;
  const signInPath = `/auth/sign-in?redirectTo=${encodeURIComponent(
    `/browser-pair?${params.toString()}`,
  )}`;

  useEffect(() => {
    if (valid && signedOut) router.replace(signInPath);
  }, [valid, signedOut, signInPath, router]);

  async function connect() {
    if (!request.success || !state) return;
    setStatus("connecting");
    setFailed(false);
    try {
      const { redirectUrl } = await browserDevicesClient.createPairing(
        request.data,
      );
      const target = new URL(redirectUrl);
      target.searchParams.set("state", state);
      window.location.assign(target.toString());
    } catch (error) {
      if (error instanceof HttpClientError && error.status === 401) {
        router.replace(signInPath);
        return;
      }
      setStatus("idle");
      setFailed(true);
    }
  }

  function cancel() {
    setStatus("cancelled");
    // Works only for a window a script may close; the text covers the rest.
    window.close();
  }

  const notice = !valid
    ? t("invalid")
    : status === "cancelled"
      ? t("cancelled")
      : session.error
        ? t("sessionError")
        : null;
  const loading = !notice && (session.isPending || !session.data?.user);

  return (
    <Card className="w-full max-w-md">
      <CardHeader className="items-center text-center">
        <Logo className="mx-auto mb-2 size-10" />
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {notice ? (
          <p role="status" className="text-center text-sm">
            {notice}
          </p>
        ) : loading ? (
          <p
            role="status"
            className="flex items-center justify-center gap-2 text-sm text-muted-foreground"
          >
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            {t("loading")}
          </p>
        ) : (
          <>
            <div className="space-y-1 rounded-lg border border-border bg-muted/30 p-3 text-sm">
              <p className="text-xs text-muted-foreground">{t("browser")}</p>
              <p className="break-words font-medium">{request.data!.name}</p>
              {email && (
                <p className="break-words text-xs text-muted-foreground">
                  {t("account", { email })}
                </p>
              )}
            </div>
            <p className="text-sm text-muted-foreground">{t("warning")}</p>
            {failed && (
              <p role="alert" className="text-sm text-destructive">
                {t("failed")}
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Button
                disabled={status === "connecting"}
                onClick={cancel}
                type="button"
                variant="outline"
              >
                {t("cancel")}
              </Button>
              <Button
                disabled={status === "connecting"}
                onClick={() => void connect()}
                type="button"
              >
                {status === "connecting" ? t("connecting") : t("connect")}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
