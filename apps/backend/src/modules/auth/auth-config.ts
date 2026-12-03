import { betterAuth } from "better-auth";
import {
  bearer,
  emailOTP,
  jwt,
  magicLink,
  multiSession,
  oneTimeToken,
  oneTap,
  organization,
  twoFactor,
  username,
} from "better-auth/plugins";
import { apiKey } from "@better-auth/api-key";
import { billingOrganizationHooks } from "../../billing-host/bindings";
import { oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { buildSsoPlugins } from "../enterprise-sso";
import { APIError } from "better-auth/api";
import { config } from "../../shared/config";
import { database } from "@sourceweft/db";
import { logger } from "../../shared/logger";
import { i18n } from "@better-auth/i18n";
import {
  AUTH_ERROR_LOCALE_DETECTION,
  AUTH_LOCALE_COOKIE,
  authErrorTranslations,
  resolveAuthErrorLocale,
} from "./auth-error-i18n";
import { resolveMailLocale } from "./mail-locale";
import { mailDeliveryConfigured } from "../mail/delivery";
import { authTrustedOrigins, buildSocialProviders } from "./social-providers";
import { createAuthMiddleware } from "better-auth/api";
import { serializeAuthLogArgs } from "./auth-log-args";
import {
  logAuthSessionCreated,
  logAuthUserCreated,
  logDesktopHandoffCompleted,
  resolveBetterAuthLogLevel,
} from "./auth-activity-log";
import {
  isPersonalOrganizationMetadata,
  parseSourceweftOrganizationKind,
  withSourceweftOrganizationKind,
} from "./organization-metadata";

/**
 * Self-leave endpoint of the `organization` plugin. It deletes the member row
 * without firing any organization hook.
 */
const ORGANIZATION_LEAVE_PATH = "/organization/leave";

/**
 * The member row `/organization/leave` answered with, or null when the leave
 * was refused. Taken from the response, which better-auth builds from the
 * stored row of the signed-in user, never from the request body.
 */
function readDepartedMember(returned: unknown) {
  if (!returned || returned instanceof APIError) {
    return null;
  }
  const { userId, organizationId } = returned as {
    userId?: unknown;
    organizationId?: unknown;
  };
  return typeof userId === "string" && typeof organizationId === "string"
    ? { userId, organizationId }
    : null;
}

/** Endpoint of the `oneTimeToken` plugin that the desktop deep link redeems. */
const DESKTOP_HANDOFF_VERIFY_PATH = "/one-time-token/verify";

function buildAcceptInvitationUrl(invitationId: string) {
  const url = new URL("/auth/accept-invitation", config.auth.webBaseUrl);
  url.searchParams.set("invitationId", invitationId);
  url.searchParams.set("redirectTo", "/dashboard");
  return url.toString();
}

const socialProviders = buildSocialProviders(config.auth);

type SoleOwnerOrganizationRow = {
  organization_id: string;
  organization_name: string | null;
};

async function assertUserHardDeleteAllowed(userId: string) {
  // Only a NON-personal (team) organization that the user solely owns should
  // block deletion. Every user has an auto-provisioned personal org where they
  // are the permanent sole owner (it can never gain or transfer owners), so
  // counting it here would make account deletion impossible for everyone — a
  // right-to-erasure defect. The metadata json path mirrors the personal-org
  // filter used in the workspace store's create/find personal-org queries.
  const result = await database.query<SoleOwnerOrganizationRow>(
    `
      select
        m."organizationId" as organization_id,
        o.name as organization_name
      from member m
      left join organization o on o.id = m."organizationId"
      where m."userId" = $1
        and m.role = 'owner'
        and (
          o.metadata is null
          or o.metadata = ''
          or o.metadata::jsonb #>> '{sourceweft,kind}' is distinct from 'personal'
        )
        and (
          select count(*)
          from member m2
          where m2."organizationId" = m."organizationId"
            and m2.role = 'owner'
        ) = 1
      limit 1
    `,
    [userId],
  );

  const row = result.rows?.[0];
  if (!row) {
    return;
  }

  const organizationLabel = row.organization_name || row.organization_id;
  throw new APIError("BAD_REQUEST", {
    message: `Transfer the owner role for organization '${organizationLabel}' before deleting this account.`,
  });
}

/**
 * Forgets what was remembered about a person in a team's workspaces, once they
 * are removed from the team or leave it. Joining deletes nothing: a guest who
 * joins, or an active member accepting a stale invitation, keeps theirs.
 */
async function deleteTeamMemberMemories(input: {
  organizationId: string;
  userId: string;
}) {
  const { deleteMemberMemories } = await import("../memory");
  try {
    await deleteMemberMemories({
      userId: input.userId,
      teamId: input.organizationId,
    });
  } catch (error) {
    logger.error("memory_member_cleanup_failed", {
      organizationId: input.organizationId,
      userId: input.userId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

type SourceweftAuthMode = "runtime" | "migration";

type SourceweftAuthOptions = {
  mode?: SourceweftAuthMode;
};

/**
 * better-auth defaults an email's post-action redirect to "/", which the
 * browser resolves against the API origin. The web app is served separately,
 * so that lands on the API's 404 instead of the product. Point any relative
 * callback at the web origin, which is already a trusted origin.
 */
function withWebCallback(url: string, fallbackPath: string) {
  const parsed = new URL(url);
  const callback = parsed.searchParams.get("callbackURL");
  const target = !callback || callback === "/" ? fallbackPath : callback;
  if (target.startsWith("/")) {
    parsed.searchParams.set(
      "callbackURL",
      new URL(target, config.auth.webBaseUrl).toString(),
    );
  }
  return parsed.toString();
}

export function createSourceweftAuth(options: SourceweftAuthOptions = {}) {
  const mode = options.mode || "runtime";
  const isRuntimeMode = mode === "runtime";

  return betterAuth({
    appName: "SourceWeft",
    baseURL: config.auth.baseUrl,
    secret: config.auth.secret,
    logger: {
      level:
        (process.env.BETTER_AUTH_LOG_LEVEL as
          "debug" | "info" | "warn" | "error" | undefined) || "info",
      log: (level, message, ...args) => {
        const resolved = resolveBetterAuthLogLevel({ level, message, args });
        const meta =
          args.length > 0 || resolved.code
            ? {
                ...(resolved.code ? { code: resolved.code } : {}),
                ...(args.length > 0
                  ? { args: serializeAuthLogArgs(args) }
                  : {}),
              }
            : undefined;
        if (resolved.level === "debug") {
          logger.debug(`[BetterAuth] ${message}`, meta);
          return;
        }
        if (resolved.level === "info") {
          logger.info(`[BetterAuth] ${message}`, meta);
          return;
        }
        if (resolved.level === "warn") {
          logger.warn(`[BetterAuth] ${message}`, meta);
          return;
        }
        logger.error(`[BetterAuth] ${message}`, meta);
      },
    },
    onAPIError: {
      errorURL: config.auth.errorUrl,
    },
    silenceWarnings: {
      oauthAuthServerConfig: true,
    },
    database,
    trustedOrigins: authTrustedOrigins(config.auth),
    socialProviders,
    user: {
      additionalFields: {
        company: {
          type: "string",
          required: false,
        },
        role: {
          type: "string",
          required: false,
        },
        timezone: {
          type: "string",
          required: false,
        },
        bio: {
          type: "string",
          required: false,
        },
      },
      changeEmail: {
        enabled: false,
      },
      deleteUser: {
        enabled: true,
        ...(isRuntimeMode
          ? {
              async beforeDelete(user) {
                await assertUserHardDeleteAllowed(user.id);
                // Hand this user's team SSO providers to a surviving owner/admin
                // before the `ssoProvider.userId` ON DELETE CASCADE would take
                // the team's identity source down with the departing account.
                // Runs after the sole-owner guard, so a team whose only owner is
                // leaving has already blocked the delete.
                const { reassignSsoProvidersOnUserDelete } =
                  await import("../enterprise-sso/lifecycle");
                await reassignSsoProvidersOnUserDelete(user.id);
                // Before any data is erased: a failed revocation must leave the
                // account exactly as it was, so deleting can be retried.
                const { revokeAppleTokensBeforeDelete } =
                  await import("./apple-account-tokens");
                await revokeAppleTokensBeforeDelete(user.id);
                // Connectors in the user's personal organization would outlive
                // the account with live provider grants (a Composio-brokered
                // Gmail connection can read the whole mailbox), because nothing
                // cascades from the user to them. Revoke every grant at its
                // provider, then delete the connectors and their indexed
                // content; a failed revocation aborts here with nothing local
                // deleted, so deleting can be retried. Connectors the user added
                // to team workspaces stay: the team shares and manages them.
                const { workspaceService } = await import("../workspace");
                const personal =
                  await workspaceService.findPersonalOrganizationMembershipByUser(
                    user.id,
                  );
                if (personal) {
                  const { connectorTeamDataRemoval } =
                    await import("../connectors");
                  try {
                    await connectorTeamDataRemoval.removeTeams([
                      personal.organizationId,
                    ]);
                  } catch (error) {
                    logger.error("connector_user_cleanup_failed", {
                      userId: user.id,
                      error:
                        error instanceof Error ? error.message : String(error),
                    });
                    throw error;
                  }
                }
                // Artifact page records carry the owner as plain text (the auth
                // tables live outside the drizzle schema), so a viewer's own
                // records and consents are erased here rather than by FK. This
                // runs before the user row goes: after it nothing could retry a
                // failed cleanup, and the records would outlive the account.
                const { artifactRecordsService } =
                  await import("../artifact-records");
                try {
                  await artifactRecordsService.deleteUserData(user.id);
                } catch (error) {
                  logger.error("artifact_record_user_cleanup_failed", {
                    userId: user.id,
                    error:
                      error instanceof Error ? error.message : String(error),
                  });
                  throw error;
                }
                // Same reason: notifications name their owner as plain text.
                const { deleteUserNotifications } =
                  await import("../notifications");
                try {
                  await deleteUserNotifications(user.id);
                } catch (error) {
                  logger.error("notification_user_cleanup_failed", {
                    userId: user.id,
                    error:
                      error instanceof Error ? error.message : String(error),
                  });
                  throw error;
                }
                // Same reason: usage records name the sender as plain text.
                const { deleteUserChatActivity } =
                  await import("../chat-activity");
                try {
                  await deleteUserChatActivity(user.id);
                } catch (error) {
                  logger.error("chat_activity_user_cleanup_failed", {
                    userId: user.id,
                    error:
                      error instanceof Error ? error.message : String(error),
                  });
                  throw error;
                }
                // Same reason: memories name their owner as plain text.
                const { deleteUserMemories } = await import("../memory");
                try {
                  await deleteUserMemories(user.id);
                } catch (error) {
                  logger.error("memory_user_cleanup_failed", {
                    userId: user.id,
                    error:
                      error instanceof Error ? error.message : String(error),
                  });
                  throw error;
                }
              },
              async sendDeleteAccountVerification(data, request) {
                const { mailService } = await import("../mail");
                const locale = await resolveMailLocale({
                  userId: data.user.id,
                  headers: request?.headers,
                });
                await mailService.sendTemplate({
                  to: data.user.email,
                  templateId: "auth.delete-account",
                  messageType: "auth.delete-account",
                  locale,
                  variables: {
                    url: data.url,
                  },
                });
              },
            }
          : {}),
      },
    },
    emailAndPassword: {
      enabled: true,
      // An unverified row is no proof that the mailbox owner created it, which
      // is what lets someone sign up under another person's address. Requiring
      // the proof also stops better-auth from revoking a password later, when
      // a magic link or email code finally proves who owns the address.
      //
      // Only where mail can be delivered. Without it the link never arrives —
      // a fresh self-hosted install would lock its own operator out — and the
      // later proof this guards against cannot happen either, since magic
      // links and email codes are not delivered.
      requireEmailVerification: mailDeliveryConfigured(),
      ...(isRuntimeMode
        ? {
            async sendResetPassword(data, request) {
              const { mailService } = await import("../mail");
              const locale = await resolveMailLocale({
                userId: data.user.id,
                headers: request?.headers,
              });
              await mailService.sendTemplate({
                to: data.user.email,
                templateId: "auth.reset-password",
                messageType: "auth.reset-password",
                locale,
                variables: {
                  url: data.url,
                },
              });
            },
          }
        : {}),
    },
    emailVerification: {
      sendOnSignUp: true,
      // Someone who signed up before verification was required gets a fresh
      // link the next time they try to sign in, so nobody is stranded. This
      // runs only after the password checks out, so it is not a way to mail
      // someone uninvited.
      sendOnSignIn: true,
      // Clicking the link should land someone in the product, not on a sign-in
      // form they have already proved they own.
      autoSignInAfterVerification: true,
      ...(isRuntimeMode
        ? {
            async sendVerificationEmail(data, request) {
              const { mailService } = await import("../mail");
              const locale = await resolveMailLocale({
                userId: data.user.id,
                headers: request?.headers,
              });
              await mailService.sendTemplate({
                to: data.user.email,
                templateId: "auth.verify-email",
                messageType: "auth.verify-email",
                locale,
                variables: {
                  url: withWebCallback(data.url, "/dashboard"),
                },
              });
            },
          }
        : {}),
    },
    rateLimit: {
      enabled: true,
      window: 10,
      max: 100,
      customRules: {
        "/api/auth/sign-in/email": {
          window: 60,
          max: 6,
        },
        "/api/auth/sign-up/email": {
          window: 60,
          max: 4,
        },
        "/api/auth/email-otp/send-verification-otp": {
          window: 60,
          max: 6,
        },
        // The verify-email view's resend button only throttles itself in the
        // browser; this is the limit that actually holds.
        "/api/auth/send-verification-email": {
          window: 60,
          max: 3,
        },
        "/api/auth/organization/invite-member": {
          window: 60,
          max: 10,
        },
        // better-auth matches a custom rule's key against the request path
        // with the `/api/auth` base path already stripped (confirmed against
        // better-auth@1.7.7's `resolveRateLimitConfig`/`normalizePathname`),
        // so these three are keyed without it — unlike the (pre-existing,
        // and as a result never-matching) `/api/auth/...` keys above. Without
        // its own rule, `/sign-in/sso` would fall under the built-in
        // `/sign-in/*` special rule (3 per 10s), too tight for a page that
        // retries IdP discovery.
        //
        // `/sign-in/sso` is keyed by client IP, and a whole office shares one
        // egress IP; the endpoint itself only computes/returns a redirect URL
        // (no credential check, no IdP round-trip), so a much higher ceiling
        // still blocks a real flood without punishing a shared-IP office.
        "/sign-in/sso": {
          window: 60,
          max: 100,
        },
        "/sso/register": {
          window: 60,
          max: 10,
        },
        "/sso/verify-domain": {
          window: 60,
          max: 6,
        },
      },
    },
    plugins: [
      username(),
      organization({
        ...(isRuntimeMode
          ? {
              async sendInvitationEmail(data, request) {
                const { mailService } = await import("../mail");
                // The invitee may not have an account yet, so there is no stored
                // preference to read; use the locale of the request that issued
                // the invitation as a best-effort signal.
                const locale = await resolveMailLocale({
                  headers: request?.headers,
                });
                await mailService.sendTemplate({
                  to: data.email,
                  templateId: "org.invitation",
                  messageType: "org.invitation",
                  locale,
                  variables: {
                    inviterLabel:
                      data.inviter.user.name || data.inviter.user.email,
                    organizationName: data.organization.name,
                    url: buildAcceptInvitationUrl(data.id),
                  },
                });
              },
              organizationHooks: {
                async beforeCreateOrganization({ organization }) {
                  return {
                    data: {
                      ...organization,
                      metadata: withSourceweftOrganizationKind(
                        organization.metadata,
                        "team",
                      ),
                    },
                  };
                },
                async beforeUpdateOrganization({ organization, member }) {
                  const { workspaceService } = await import("../workspace");
                  const existing = await workspaceService.getOrganization(
                    member.organizationId,
                  );

                  if (!existing) {
                    throw new APIError("BAD_REQUEST", {
                      message: "Organization not found.",
                    });
                  }

                  const existingKind = parseSourceweftOrganizationKind(
                    existing.metadata,
                  );

                  if (organization.metadata !== undefined) {
                    const nextKind = parseSourceweftOrganizationKind(
                      organization.metadata,
                    );

                    if (nextKind !== existingKind) {
                      throw new APIError("BAD_REQUEST", {
                        message: "Organization type cannot be changed.",
                      });
                    }
                  }

                  if (existingKind !== "personal") {
                    return { data: organization };
                  }

                  if (
                    organization.name !== undefined ||
                    organization.slug !== undefined
                  ) {
                    throw new APIError("BAD_REQUEST", {
                      message: "Personal workspace cannot be renamed.",
                    });
                  }

                  if (
                    organization.metadata !== undefined &&
                    !isPersonalOrganizationMetadata(organization.metadata)
                  ) {
                    throw new APIError("BAD_REQUEST", {
                      message: "Personal workspace type cannot be changed.",
                    });
                  }

                  return { data: organization };
                },
                async beforeAddMember({ organization }) {
                  if (isPersonalOrganizationMetadata(organization.metadata)) {
                    throw new APIError("BAD_REQUEST", {
                      message: "Personal workspace cannot add members.",
                    });
                  }

                  await billingOrganizationHooks.beforeAddMember(
                    organization.id,
                  );
                },
                async beforeCreateInvitation({ organization }) {
                  if (isPersonalOrganizationMetadata(organization.metadata)) {
                    throw new APIError("BAD_REQUEST", {
                      message: "Personal workspace cannot invite members.",
                    });
                  }

                  await billingOrganizationHooks.beforeInviteMember(
                    organization.id,
                  );
                },
                async beforeAcceptInvitation({ organization }) {
                  if (isPersonalOrganizationMetadata(organization.metadata)) {
                    throw new APIError("BAD_REQUEST", {
                      message: "Personal workspace cannot accept invitations.",
                    });
                  }

                  await billingOrganizationHooks.beforeAcceptInvitation(
                    organization.id,
                  );
                },
                async beforeDeleteOrganization({ organization, user }) {
                  if (isPersonalOrganizationMetadata(organization.metadata)) {
                    throw new APIError("BAD_REQUEST", {
                      message: "Personal workspace cannot be deleted.",
                    });
                  }
                  // Revoke every connector grant of the team at its provider,
                  // then delete its connectors and their indexed content:
                  // workspaces are not foreign-keyed to the organization, so
                  // nothing else removes them and the grants would stay live.
                  // Runs first because it is the step that can fail (a provider
                  // error aborts the delete with nothing local changed).
                  const { connectorTeamDataRemoval } =
                    await import("../connectors");
                  await connectorTeamDataRemoval.removeTeams([organization.id]);
                  // Remove the team's SSO providers and their linked `account`
                  // rows: otherwise a verified provider keeps blocking its domain
                  // for every other team, and no one can delete it once its org
                  // is gone. Runs here (before the org row goes) so the audit
                  // sink still exists.
                  const { deleteSsoProvidersForOrganization } =
                    await import("../enterprise-sso/lifecycle");
                  await deleteSsoProvidersForOrganization({
                    organizationId: organization.id,
                    actorUserId: user?.id ?? null,
                  });
                  // Last, so a step above that aborts the delete leaves the
                  // members' memories in place.
                  const { deleteTeamMemories } = await import("../memory");
                  try {
                    await deleteTeamMemories(organization.id);
                  } catch (error) {
                    logger.error("memory_team_cleanup_failed", {
                      organizationId: organization.id,
                      error:
                        error instanceof Error ? error.message : String(error),
                    });
                    throw error;
                  }
                },
                async afterCreateOrganization({ organization, user }) {
                  const { onboardingService } = await import("../onboarding");
                  await onboardingService.provisionOrganization({
                    organizationId: organization.id,
                    userId: user.id,
                  });
                },
                // `user` in these hooks is the member the change is about, not
                // whoever triggered it — see better-auth's crud-members route.
                async afterAddMember({ organization, user }) {
                  const { workspaceService } = await import("../workspace");

                  // Rejoin must be a clean slate. `/organization/leave`
                  // (self-leave) deletes the member row but fires NO org hook, so
                  // explicit workspace_memberships overrides from a prior stint
                  // can survive and silently re-grant access on rejoin. Clear
                  // them before granting so access is only what we re-grant
                  // now. (Admin-initiated removal already clears these in
                  // afterRemoveMember; this covers the self-leave path.)
                  await workspaceService.revokeOrganizationWorkspaceAccess({
                    organizationId: organization.id,
                    userId: user.id,
                  });

                  // Only makes sure the shared workspace exists. Membership of
                  // it is derived, so this user — and every existing teammate —
                  // is in it already.
                  await workspaceService.ensureMembershipWorkspace({
                    organizationId: organization.id,
                    userId: user.id,
                  });

                  const { teamAuditService } = await import("../team-audit");
                  await teamAuditService.record({
                    teamId: organization.id,
                    actorUserId: user.id,
                    action: "organization.member_added",
                    targetType: "member",
                    targetId: user.id,
                  });

                  logger.info("Team member added; paid seat count unchanged", {
                    organizationId: organization.id,
                    memberUserId: user.id,
                  });
                },
                async afterRemoveMember({ organization, user }) {
                  // Access is derived from the `member` row that has just been
                  // deleted, so it is already gone. This clears leftover
                  // explicit overrides, which access must not depend on:
                  // `/organization/leave` deletes the same row and fires no
                  // organization hook (its memory cleanup is in `hooks.after`).
                  const { workspaceService } = await import("../workspace");
                  await workspaceService.revokeOrganizationWorkspaceAccess({
                    organizationId: organization.id,
                    userId: user.id,
                  });
                  await deleteTeamMemberMemories({
                    organizationId: organization.id,
                    userId: user.id,
                  });

                  logger.info(
                    "Team member removed; paid seat count unchanged",
                    {
                      organizationId: organization.id,
                      memberUserId: user.id,
                    },
                  );
                },
                // No `afterUpdateMemberRole`: the workspace role follows from
                // the organization role on every read, so a promotion takes
                // effect without anything being rewritten.
                async afterAcceptInvitation({ organization, user }) {
                  const { workspaceService } = await import("../workspace");

                  // Same clean-slate guarantee as afterAddMember: a user who
                  // previously self-left (no hook fired) may still have stale
                  // workspace overrides for this org. Clear them before the
                  // (re)grant so rejoining never inherits pre-existing access.
                  await workspaceService.revokeOrganizationWorkspaceAccess({
                    organizationId: organization.id,
                    userId: user.id,
                  });

                  await workspaceService.ensureMembershipWorkspace({
                    organizationId: organization.id,
                    userId: user.id,
                  });

                  const { teamAuditService } = await import("../team-audit");
                  await teamAuditService.record({
                    teamId: organization.id,
                    actorUserId: user.id,
                    action: "organization.invitation_accepted",
                    targetType: "member",
                    targetId: user.id,
                  });

                  logger.info(
                    "Team invitation accepted; paid seat count unchanged",
                    {
                      organizationId: organization.id,
                      memberUserId: user.id,
                    },
                  );
                },
              },
            }
          : {}),
      }),
      twoFactor({
        issuer: "SourceWeft",
        ...(isRuntimeMode
          ? {
              otpOptions: {
                async sendOTP({ user, otp }, ctx) {
                  const { mailService } = await import("../mail");
                  const locale = await resolveMailLocale({
                    userId: user.id,
                    headers: ctx?.headers,
                  });
                  await mailService.sendTemplate({
                    to: user.email,
                    templateId: "auth.two-factor-otp",
                    messageType: "auth.two-factor-otp",
                    locale,
                    variables: {
                      otp,
                    },
                  });
                },
              },
            }
          : {}),
      }),
      multiSession({
        maximumSessions: 8,
      }),
      apiKey([
        {
          configId: "user",
          references: "user",
          defaultPrefix: "vmu_",
          enableMetadata: true,
          requireName: true,
        },
        {
          configId: "organization",
          references: "organization",
          defaultPrefix: "vmo_",
          enableMetadata: true,
          requireName: true,
        },
      ]),
      ...(isRuntimeMode && config.auth.googleOneTapClientId
        ? [
            oneTap({
              clientId: config.auth.googleOneTapClientId,
            }),
          ]
        : []),
      emailOTP({
        sendVerificationOnSignUp: false,
        allowedAttempts: 5,
        resendStrategy: "reuse",
        ...(isRuntimeMode
          ? {
              async sendVerificationOTP({ email, otp, type }, ctx) {
                const { mailService } = await import("../mail");
                const templateType =
                  type === "email-verification" || type === "forget-password"
                    ? type
                    : "sign-in";
                // OTP is keyed by email; the recipient may be signing up or
                // resetting a password without a stored preference, so resolve
                // from the request.
                const locale = await resolveMailLocale({
                  headers: ctx?.headers,
                });

                await mailService.sendTemplate({
                  to: email,
                  templateId: `auth.email-otp.${templateType}`,
                  messageType: "auth.email-otp",
                  locale,
                  variables: {
                    otp,
                    type,
                  },
                });
              },
            }
          : {
              async sendVerificationOTP() {},
            }),
      }),
      magicLink(
        isRuntimeMode
          ? {
              async sendMagicLink({ email, url }, ctx) {
                const { mailService } = await import("../mail");
                const locale = await resolveMailLocale({
                  headers: ctx?.headers,
                });
                await mailService.sendTemplate({
                  to: email,
                  templateId: "auth.magic-link",
                  messageType: "auth.magic-link",
                  locale,
                  variables: {
                    url,
                  },
                });
              },
            }
          : {
              async sendMagicLink() {},
            },
      ),
      oneTimeToken({
        expiresIn: 1,
        storeToken: "hashed",
      }),
      passkey({
        rpID: config.auth.passkey.rpId,
        rpName: config.auth.passkey.rpName,
        origin: config.auth.passkey.origin,
      }),
      jwt(),
      bearer({
        requireSignature: true,
      }),
      oauthProvider({
        loginPage: "/auth/sign-in",
        consentPage: "/auth/consent",
        allowDynamicClientRegistration: false,
        allowUnauthenticatedClientRegistration: false,
        resources: [config.auth.baseUrl],
        cachedResources: new Set([config.auth.baseUrl]),
        enforcePerClientResources: true,
        clientRegistrationDefaultResources: [config.auth.baseUrl],
        scopes: ["openid", "profile", "email", "offline_access"],
        cachedTrustedClients: new Set(
          config.auth.extensionEnabled ? [config.auth.extensionClientId] : [],
        ),
      }),
      // Registered outside the isRuntimeMode branching below so that
      // `auth migrate` (mode: "migration") still creates its table.
      ...buildSsoPlugins(),
      // Localizes better-auth error messages for the request locale. Registered
      // last so its `after` hook runs after every other plugin's and can
      // translate errors surfaced by any of them (design §16, D11).
      i18n({
        translations: authErrorTranslations,
        defaultLocale: "en",
        detection: [...AUTH_ERROR_LOCALE_DETECTION],
        localeCookie: AUTH_LOCALE_COOKIE,
        getLocale: resolveAuthErrorLocale,
      }),
    ],
    ...(isRuntimeMode
      ? {
          hooks: {
            after: createAuthMiddleware(async (ctx) => {
              // The desktop app redeems the deep-linked one-time token here;
              // the handoff is complete once the verify endpoint has answered.
              if (ctx.path === DESKTOP_HANDOFF_VERIFY_PATH) {
                logDesktopHandoffCompleted(ctx.context.returned);
              }
              if (ctx.path === ORGANIZATION_LEAVE_PATH) {
                const departed = readDepartedMember(ctx.context.returned);
                if (departed) {
                  await deleteTeamMemberMemories(departed);
                }
              }
            }),
          },
          databaseHooks: {
            user: {
              create: {
                after: async (user) => {
                  logAuthUserCreated(user);
                },
              },
            },
            // Apple refresh tokens are sealed with the client that issued
            // them, so account deletion can revoke them (see
            // protectAppleAccountWrite).
            account: {
              create: {
                before: async (account, context) => {
                  const { protectAppleAccountWrite } =
                    await import("./apple-account-tokens");
                  protectAppleAccountWrite(account, context);
                },
              },
              update: {
                before: async (account, context) => {
                  const { protectAppleAccountWrite } =
                    await import("./apple-account-tokens");
                  protectAppleAccountWrite(account, context);
                },
              },
            },
            session: {
              delete: {
                after: async (session) => {
                  const { revokeSessionDeviceAccess } =
                    await import("../devices/access");
                  await revokeSessionDeviceAccess(session.id);
                },
              },
              create: {
                // Every sign-in method — password, email code, social/SSO,
                // passkey, one-tap — mints its session through
                // `internalAdapter.createSession`, which fires this hook before
                // the row is written (better-auth@1.7.7 `createWithHooks`), so
                // it is the one place a suspended account is refused for all of
                // them (Issue #783). The gate defers while a better-auth
                // transaction is active — the SSO sign-in holds the provider row
                // lock across session creation, and a pooled suspension lookup
                // here would check out a second connection and deadlock the pool
                // under concurrency; the SSO path refuses instead in
                // `provisionSsoUser`, after that transaction commits. A failing
                // lookup throws, which refuses the sign-in — it never admits.
                before: async (session) => {
                  const { assertSessionCreationAllowed } =
                    await import("./session-suspension-gate");
                  await assertSessionCreationAllowed(session.userId);
                },
                after: async (session, context) => {
                  logAuthSessionCreated(session, context);
                  const { onboardingService } = await import("../onboarding");
                  await onboardingService.handleSessionCreated({
                    userId: session.userId,
                    headers: context?.headers ?? null,
                  });
                },
              },
            },
          },
        }
      : {}),
  });
}
