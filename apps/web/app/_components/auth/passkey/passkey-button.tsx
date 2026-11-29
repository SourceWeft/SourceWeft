"use client"

import { useSignInRedirect } from "@/lib/auth/sign-in-redirect"
import { recordAuthIntent } from "@/lib/analytics/auth-intent"
import {
  type AuthView,
  authMutationKeys,
  authQueryKeys
} from "@better-auth-ui/core"
import type { PasskeyAuthClient } from "@better-auth-ui/core/plugins/passkey"
import { useAuth, useAuthPlugin } from "@better-auth-ui/react"
import {
  usePasskeyAutoFill,
  useSignInPasskey
} from "@better-auth-ui/react/plugins/passkey"
import { useIsMutating, useQueryClient } from "@tanstack/react-query"
import { Fingerprint } from "lucide-react"
import { useCallback, useMemo } from "react"

import { Button } from "@sourceweft/ui-web/components/ui/button"
import { Spinner } from "@sourceweft/ui-web/components/ui/spinner"
import { passkeyPlugin } from "@/lib/auth/passkey-plugin"
import { cn } from "@sourceweft/ui-web/lib/utils"

export type PasskeyButtonProps = {
  /** @remarks `AuthView` */
  view?: AuthView
}

/**
 * "Continue with Passkey" button rendered alongside the password sign-in form.
 *
 * Hidden on the sign-up view where passkey sign-in isn't applicable.
 *
 * @param view - Current auth view. Hides the button on `"signUp"`.
 */
export function PasskeyButton({ view }: PasskeyButtonProps) {
  const { authClient, localization, redirectTo, navigate } =
    useAuth<PasskeyAuthClient>()
  const { localization: passkeyLocalization } = useAuthPlugin(passkeyPlugin)
  const queryClient = useQueryClient()
  const { redirect, redirectingBy } = useSignInRedirect()

  const handleSuccess = useCallback(async () => {
    recordAuthIntent("passkey", redirectTo)
    await queryClient.invalidateQueries(
      { queryKey: authQueryKeys.session },
      { cancelRefetch: false }
    )
    redirect("passkey", () => navigate({ to: redirectTo }))
  }, [navigate, queryClient, redirect, redirectTo])
  const fetchOptions = useMemo(
    () => ({ onSuccess: handleSuccess }),
    [handleSuccess]
  )

  const { mutate: signInPasskey, isPending: passkeyPending } =
    useSignInPasskey(authClient)

  // Surface passkeys in the browser's autofill dropdown on every view where
  // this button is shown.
  usePasskeyAutoFill(authClient, {
    enabled: view !== "signUp",
    fetchOptions
  })

  const signInMutating = useIsMutating({
    mutationKey: authMutationKeys.signIn.all
  })
  const signUpMutating = useIsMutating({
    mutationKey: authMutationKeys.signUp.all
  })
  const isPending =
    signInMutating + signUpMutating > 0 || redirectingBy !== null

  // Passkey sign-in isn't relevant on the sign-up flow.
  if (view === "signUp") return null

  return (
    <Button
      type="button"
      variant="outline"
      disabled={isPending}
      className={cn("w-full", isPending && "pointer-events-none opacity-50")}
      onClick={() => signInPasskey({ autoFill: false, fetchOptions })}
    >
      {passkeyPending || redirectingBy === "passkey" ? (
        <Spinner />
      ) : (
        <Fingerprint />
      )}
      {localization.auth.continueWith.replace(
        "{{provider}}",
        passkeyLocalization.passkey
      )}
    </Button>
  )
}
