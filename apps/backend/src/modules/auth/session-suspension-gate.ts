import { APIError } from "better-auth/api";
import { ACCOUNT_SUSPENDED_MESSAGE } from "./auth-error-i18n";
import {
  ACCOUNT_SUSPENDED_CODE,
  isUserSuspended,
} from "../user-suspension/store";

/**
 * The `session.create.before` gate for Issue #783: a suspended account is
 * refused at the one place every sign-in method mints its session.
 *
 * It must NOT acquire a second pooled connection while a better-auth
 * transaction is holding one. Enterprise SSO wraps the whole sign-in — resolve
 * user, create user/account AND create session — in a single transaction while
 * it holds the provider row lock (`@better-auth/sso`
 * `lockSSOProviderForAccountLink`). A pooled `isUserSuspended` here would check
 * out a SECOND connection against that held one; under concurrent sign-ins
 * through one provider every connection ends up holding a locked transaction and
 * waiting for a second one, deadlocking the pool. So when a transaction is
 * active this gate defers: the SSO path refuses a suspended account in
 * `provisionSsoUser`, which runs AFTER that transaction commits and holds no
 * lock (the session row exists but its cookie is not set until provisioning
 * returns, so revoking it there still hands out no usable session).
 *
 * No other sign-in path mints its session inside a transaction: social and
 * one-tap create the session only after their user-creation transaction has
 * committed, and password, email code, passkey and magic link create it outside
 * any transaction. The sole in-transaction mint besides SSO is sign-up, whose
 * user is brand new and therefore never suspended — so deferring there refuses
 * nobody who should be refused.
 *
 * A failing lookup throws, which refuses the sign-in; it never reads as "not
 * suspended".
 */

/** The transaction-state slice this gate reads from the better-auth adapter. */
type AdapterHookStore = { isTransactionActive?: boolean } | undefined;

export type SessionSuspensionGateDeps = {
  /** The current better-auth DB-adapter async store, if any. */
  currentAdapterStore: () => Promise<AdapterHookStore>;
  isSuspended: (userId: string) => Promise<boolean>;
};

const defaultDeps: SessionSuspensionGateDeps = {
  currentAdapterStore: async () => {
    const { getCurrentDBAdapterAsyncLocalStorage } = await import(
      "@better-auth/core/context"
    );
    return (await getCurrentDBAdapterAsyncLocalStorage()).getStore();
  },
  isSuspended: isUserSuspended,
};

/**
 * Throws `FORBIDDEN` / `ACCOUNT_SUSPENDED` when the account owning a
 * to-be-created session is suspended, EXCEPT while a better-auth transaction is
 * active — see the module comment. Returns normally (allows the session) when
 * the user is not suspended or when the check is deferred to the post-commit SSO
 * path.
 */
export async function assertSessionCreationAllowed(
  userId: string,
  deps: SessionSuspensionGateDeps = defaultDeps,
): Promise<void> {
  const store = await deps.currentAdapterStore();
  if (store?.isTransactionActive) {
    // A lock/transaction connection is held (SSO): defer to provisionSsoUser.
    return;
  }
  if (await deps.isSuspended(userId)) {
    throw new APIError("FORBIDDEN", {
      code: ACCOUNT_SUSPENDED_CODE,
      message: ACCOUNT_SUSPENDED_MESSAGE,
    });
  }
}
