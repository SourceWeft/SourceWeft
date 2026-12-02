/**
 * The reserved gateway profile alias for automatic memory extraction.
 *
 * It is a chat-kind profile that the platform pays for (memory extraction never
 * bills a tenant), so it is kept entirely internal: it is never listed in the
 * model catalog, never selectable as a thread/persona/scheduled-task model, and
 * a GLOBAL turn or deliverable job may never run on it. The shipped
 * `model-gateway.global.json` does not declare it, so the feature stays off
 * until a deployment adds the profile — there is no environment variable and no
 * fallback to any other profile.
 *
 * The constant lives in a dependency-free module so both the gateway config
 * validation (`global-config.ts`) and the feature modules that must hide the
 * alias can import it without pulling in the runtime or the config loader, and
 * without tripping the gateway module-boundary guard.
 */
export const MEMORY_PROFILE_ALIAS = "memory-default";

/**
 * Whether an alias (profile alias or model alias) is the reserved
 * memory-extraction alias. Trimmed so a client-supplied value with surrounding
 * whitespace cannot slip past the reservation.
 */
export function isReservedMemoryProfileAlias(
  alias: string | null | undefined,
): boolean {
  return typeof alias === "string" && alias.trim() === MEMORY_PROFILE_ALIAS;
}
