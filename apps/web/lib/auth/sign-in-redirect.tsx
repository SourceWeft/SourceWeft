"use client"

import { useAuth } from "@better-auth-ui/react"
import { useRouter } from "next/navigation"
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useTransition
} from "react"

type SignInRedirect = {
  /** The action the page is leaving through, or `null` while it is staying. */
  redirectingBy: string | null
  /** Run an in-app navigation, pending until the destination replaces the page. */
  redirect: (source: string, navigate: () => void) => void
  /** The browser is already leaving the app, e.g. for an OAuth provider. */
  leave: (source: string) => void
}

const SignInRedirectContext = createContext<SignInRedirect>({
  redirectingBy: null,
  redirect: (_source, navigate) => navigate(),
  leave: () => {}
})

export function useSignInRedirect() {
  return useContext(SignInRedirectContext)
}

/**
 * Covers the gap between a successful sign-in and the next page: the request
 * is over, but the sign-in view stays on screen while the destination loads.
 * The auth buttons read this to keep their spinner and stay disabled.
 *
 * Remount it to reset, which a page restored from the back/forward cache needs.
 */
export function SignInRedirectProvider({ children }: { children: ReactNode }) {
  const { redirectTo } = useAuth()
  const router = useRouter()
  const [isNavigating, startNavigation] = useTransition()
  const [source, setSource] = useState<string | null>(null)
  const [hasLeft, setHasLeft] = useState(false)

  // Fetch the destination while the user is still typing. Only dashboard
  // pages: other targets may be endpoints that act when requested.
  useEffect(() => {
    if (/^\/dashboard([/?#]|$)/.test(redirectTo)) router.prefetch(redirectTo)
  }, [redirectTo, router])

  const redirect = useCallback(
    (nextSource: string, navigate: () => void) => {
      setSource(nextSource)
      startNavigation(navigate)
    },
    []
  )
  const leave = useCallback((nextSource: string) => {
    setSource(nextSource)
    setHasLeft(true)
  }, [])

  const redirectingBy = isNavigating || hasLeft ? source : null
  const value = useMemo(
    () => ({ redirectingBy, redirect, leave }),
    [redirectingBy, redirect, leave]
  )

  return (
    <SignInRedirectContext.Provider value={value}>
      {children}
    </SignInRedirectContext.Provider>
  )
}
