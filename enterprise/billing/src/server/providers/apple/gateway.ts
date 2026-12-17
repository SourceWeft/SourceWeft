import {
  APIError,
  APIException,
  AppStoreServerAPIClient,
  AutoRenewStatus,
  Environment,
  InAppOwnershipType,
  SignedDataVerifier,
  Status,
  VerificationException,
  VerificationStatus,
  type JWSTransactionDecodedPayload,
  type StatusResponse,
} from "@apple/app-store-server-library";
import { BillingError } from "../../errors";
import type { AppleBillingConfig } from "../../types";
import { APPLE_ROOT_CERTIFICATES } from "./root-certificates";
import type {
  AppleEnvironment,
  AppleGateway,
  AppleNotification,
  AppleSubscription,
  AppleTransaction,
} from "./types";

const API_TIMEOUT_MS = 15_000;

const LIBRARY_ENVIRONMENT = {
  production: Environment.PRODUCTION,
  sandbox: Environment.SANDBOX,
} as const;

const SUBSCRIPTION_STATUS: Record<number, AppleSubscription["status"]> = {
  [Status.ACTIVE]: "active",
  [Status.EXPIRED]: "expired",
  [Status.BILLING_RETRY]: "billing_retry",
  [Status.BILLING_GRACE_PERIOD]: "grace_period",
  [Status.REVOKED]: "revoked",
};

/** Apple can answer these for a purchase it has only just signed. */
const NOT_FOUND_ERRORS = new Set<number>([
  APIError.ACCOUNT_NOT_FOUND,
  APIError.ACCOUNT_NOT_FOUND_RETRYABLE,
  APIError.ORIGINAL_TRANSACTION_ID_NOT_FOUND,
  APIError.ORIGINAL_TRANSACTION_ID_NOT_FOUND_RETRYABLE,
  APIError.TRANSACTION_ID_NOT_FOUND,
]);

type StatusSource = (
  environment: AppleEnvironment,
  originalTransactionId: string,
) => Promise<StatusResponse>;

function invalid(reason: string) {
  return new BillingError(
    "APPLE_SIGNATURE_INVALID",
    401,
    "The App Store data could not be verified",
    { reason },
  );
}

function unavailable(reason: string) {
  return new BillingError(
    "APPLE_UNAVAILABLE",
    503,
    "Apple could not be reached to confirm this purchase",
    { reason },
  );
}

function notFound() {
  return new BillingError(
    "APPLE_PURCHASE_NOT_FOUND",
    503,
    "Apple does not list this purchase yet",
  );
}

/**
 * Which environment a signed value says it belongs to. Read before the
 * signature is checked, only to choose the verifier; that verifier then rejects
 * the value unless its signed environment is the one it was chosen for.
 */
function claimedEnvironment(signed: string): AppleEnvironment {
  let environment: unknown;
  try {
    const payload = JSON.parse(
      Buffer.from(signed.split(".")[1] ?? "", "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    const nested = (payload.data ?? payload.summary ?? payload.appData) as
      { environment?: unknown } | undefined;
    environment = payload.environment ?? nested?.environment;
  } catch {
    throw invalid("malformed");
  }
  if (environment === Environment.PRODUCTION) return "production";
  if (environment === Environment.SANDBOX) return "sandbox";
  throw invalid("environment");
}

function required<T>(value: T | null | undefined, field: string): T {
  if (value === undefined || value === null || value === "")
    throw invalid(`missing ${field}`);
  return value;
}

function toTransaction(
  environment: AppleEnvironment,
  payload: JWSTransactionDecodedPayload,
): AppleTransaction {
  return {
    environment,
    transactionId: required(payload.transactionId, "transactionId"),
    originalTransactionId: required(
      payload.originalTransactionId,
      "originalTransactionId",
    ),
    productId: required(payload.productId, "productId"),
    purchasedAt: new Date(required(payload.purchaseDate, "purchaseDate")),
    expiresAt: payload.expiresDate ? new Date(payload.expiresDate) : null,
    revokedAt: payload.revocationDate ? new Date(payload.revocationDate) : null,
    appAccountToken: payload.appAccountToken?.toLowerCase() ?? null,
    familyShared:
      payload.inAppOwnershipType === InAppOwnershipType.FAMILY_SHARED,
    priceMilliunits: payload.price ?? null,
    currency: payload.currency ?? null,
  };
}

/** Apple's signature checks and the App Store Server API. */
export class AppStoreGateway implements AppleGateway {
  private readonly verifiers: Record<AppleEnvironment, SignedDataVerifier>;
  private readonly statuses: StatusSource;

  constructor(
    config: AppleBillingConfig,
    options: {
      rootCertificates?: Buffer[];
      /** Asks Apple whether a signing certificate was revoked. */
      checkRevocation?: boolean;
      statuses?: StatusSource;
    } = {},
  ) {
    const verifier = (environment: AppleEnvironment) =>
      new SignedDataVerifier(
        options.rootCertificates ?? APPLE_ROOT_CERTIFICATES,
        options.checkRevocation ?? true,
        LIBRARY_ENVIRONMENT[environment],
        config.bundleId,
        config.appAppleId,
      );
    this.verifiers = {
      production: verifier("production"),
      sandbox: verifier("sandbox"),
    };
    this.statuses =
      options.statuses ??
      ((environment, originalTransactionId) =>
        new AppStoreServerAPIClient(
          config.privateKey,
          config.keyId,
          config.issuerId,
          config.bundleId,
          LIBRARY_ENVIRONMENT[environment],
        ).getAllSubscriptionStatuses(originalTransactionId));
  }

  async verifyTransaction(signedTransaction: string) {
    const environment = claimedEnvironment(signedTransaction);
    return toTransaction(
      environment,
      await this.verify(() =>
        this.verifiers[environment].verifyAndDecodeTransaction(
          signedTransaction,
        ),
      ),
    );
  }

  async verifyNotification(signedPayload: string): Promise<AppleNotification> {
    const environment = claimedEnvironment(signedPayload);
    const payload = await this.verify(() =>
      this.verifiers[environment].verifyAndDecodeNotification(signedPayload),
    );
    const signedTransaction = payload.data?.signedTransactionInfo;
    return {
      id: required(payload.notificationUUID, "notificationUUID"),
      environment,
      type: required(payload.notificationType, "notificationType"),
      subtype: payload.subtype ?? null,
      transaction: signedTransaction
        ? await this.verifyTransaction(signedTransaction)
        : null,
    };
  }

  async getSubscription(
    environment: AppleEnvironment,
    originalTransactionId: string,
  ): Promise<AppleSubscription> {
    const response = await this.fetchStatuses(
      environment,
      originalTransactionId,
    );
    const item = response.data
      ?.flatMap((group) => group.lastTransactions ?? [])
      .find((entry) => entry.originalTransactionId === originalTransactionId);
    if (!item) throw notFound();

    const status = SUBSCRIPTION_STATUS[Number(item.status)];
    if (!status) throw unavailable(`unknown status ${item.status}`);
    const verifier = this.verifiers[environment];
    const transaction = toTransaction(
      environment,
      await this.verify(() =>
        verifier.verifyAndDecodeTransaction(
          required(item.signedTransactionInfo, "signedTransactionInfo"),
        ),
      ),
    );
    const renewal = item.signedRenewalInfo
      ? await this.verify(() =>
          verifier.verifyAndDecodeRenewalInfo(item.signedRenewalInfo!),
        )
      : null;
    return {
      status: transaction.revokedAt ? "revoked" : status,
      transaction,
      autoRenews: renewal?.autoRenewStatus === AutoRenewStatus.ON,
    };
  }

  private async fetchStatuses(
    environment: AppleEnvironment,
    originalTransactionId: string,
  ) {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.statuses(environment, originalTransactionId),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(unavailable("timeout")),
            API_TIMEOUT_MS,
          );
        }),
      ]);
    } catch (error) {
      if (error instanceof BillingError) throw error;
      if (error instanceof APIException) {
        if (NOT_FOUND_ERRORS.has(Number(error.apiError))) throw notFound();
        throw unavailable(
          `HTTP ${error.httpStatusCode}, code ${error.apiError ?? "none"}`,
        );
      }
      throw unavailable("network");
    } finally {
      clearTimeout(timer);
    }
  }

  private async verify<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof BillingError) throw error;
      if (
        error instanceof VerificationException &&
        error.status === VerificationStatus.RETRYABLE_VERIFICATION_FAILURE
      )
        throw unavailable("certificate check");
      throw invalid(
        error instanceof VerificationException
          ? VerificationStatus[error.status]
          : "unknown",
      );
    }
  }
}
