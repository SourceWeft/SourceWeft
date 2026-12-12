/**
 * Resolves the dedicated `memory-default` chat profile the background tidy job
 * runs on, or `null` when the feature is unavailable.
 *
 * It returns `null` in two cases, both meaning "tidy is off": the profile is
 * not declared at all, or it is declared but no route target behind the alias
 * has a `globalReady` provider. `resolveModelGatewayProfile` on its own returns
 * the row even when every provider is disabled or keyless, so the readiness
 * check is layered on here — without it, the tidy would try to run and fail at
 * the model call instead of staying quietly off. There is no environment
 * variable and no fallback to any other profile.
 */
import {
  isGatewayProfileAliasGlobalReady,
  MEMORY_PROFILE_ALIAS,
  resolveModelGatewayProfile,
  type RuntimeModelGatewayProfile,
} from "../../../shared/model-gateway";

type ResolveProfileFn = () => Promise<RuntimeModelGatewayProfile | null>;
type AliasReadyFn = (profileAlias: string) => Promise<boolean>;

async function defaultResolveProfile(): Promise<RuntimeModelGatewayProfile | null> {
  // `defaultRequired: false` so an absent alias reads as null rather than
  // throwing: when the deployment ships no `memory-default` profile the tidy is
  // simply off, with no fallback to the default chat model.
  return resolveModelGatewayProfile({
    kind: "chat",
    requestedProfileAlias: MEMORY_PROFILE_ALIAS,
    defaultRequired: false,
  });
}

export async function resolveMemoryProfile(
  deps: {
    resolveProfile?: ResolveProfileFn;
    isAliasGlobalReady?: AliasReadyFn;
  } = {},
): Promise<RuntimeModelGatewayProfile | null> {
  const resolveProfile = deps.resolveProfile ?? defaultResolveProfile;
  const isAliasGlobalReady =
    deps.isAliasGlobalReady ?? isGatewayProfileAliasGlobalReady;

  const profile = await resolveProfile();
  if (!profile) return null;

  const ready = await isAliasGlobalReady(profile.profileAlias);
  return ready ? profile : null;
}
