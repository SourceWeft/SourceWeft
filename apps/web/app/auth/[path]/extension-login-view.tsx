"use client";

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@sourceweft/ui-web/components/ui/card";
import { Logo } from "@sourceweft/ui-web/logo";

import { authClient } from "../../../lib/auth-client";
import { safeRedirectPath } from "../../../lib/safe-redirect-path";

const SESSION_POLL_MS = 2000;

/**
 * Sign-in inside the extension's side panel. Provider and passkey sign-in
 * cannot run in a frame, so every method happens in an ordinary tab; the tab
 * and the panel share the session, which this view waits for.
 */
export function ExtensionLoginView({ path }: { path: string }) {
  const t = useTranslations("authPages.extensionLogin");
  const [opened, setOpened] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const check = async () => {
      const session = await authClient
        .getSession({ query: { disableCookieCache: true } })
        .catch(() => null);
      if (cancelled) {
        return;
      }
      if (session?.data?.user) {
        const query = new URLSearchParams(window.location.search);
        window.location.replace(safeRedirectPath(query.get("redirectTo")));
        return;
      }
      timer = window.setTimeout(check, SESSION_POLL_MS);
    };
    void check();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  function openSignIn() {
    const url = new URL(`/auth/${path}`, window.location.origin);
    url.search = window.location.search;
    window.open(url.toString(), "_blank", "noopener,noreferrer");
    setOpened(true);
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader className="items-center text-center">
        <Logo className="mx-auto mb-2 size-10" />
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Button type="button" onClick={openSignIn}>
          <ExternalLink aria-hidden="true" />
          {opened ? t("openAgain") : t("signIn")}
        </Button>
        {opened && (
          <p
            aria-live="polite"
            className="text-center text-sm text-muted-foreground"
          >
            {t("waiting")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
