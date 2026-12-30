import type { PendingInputDisposition } from "@sourceweft/contracts/pending-input";

export type SteerRunSummary = {
  runId: string;
  ownerUserId: string;
  status: string;
  userChat: boolean;
  settingsKey: string;
  sourceScopeIds: string[];
  usableInputTokens: number | null;
};

export type SteerItemSummary = {
  authorUserId: string;
  holdCode: string | null;
  usesCommandOrSkill: boolean;
  settingsKey: string;
  mentionedSourceIds: string[];
  estimatedTokens: number | null;
};

const TURN_SETTINGS_KEY_FIELDS = [
  "llm",
  "image",
  "vision",
  "imageProfileAlias",
  "visionProfileAlias",
  "tools",
  "sourceIds",
  "mcpInstallIds",
  "localCaller",
] as const;

const SORTED_ID_LIST_FIELDS = new Set<(typeof TURN_SETTINGS_KEY_FIELDS)[number]>([
  "sourceIds",
  "mcpInstallIds",
]);

function canonicalize(value: unknown): unknown {
  if (value === null || value === undefined) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => canonicalize(entry));
  }
  if (typeof value === "object") {
    const sortedKeys = Object.keys(value as Record<string, unknown>).sort();
    const result: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      const canonical = canonicalize((value as Record<string, unknown>)[key]);
      if (canonical !== undefined) {
        result[key] = canonical;
      }
    }
    return result;
  }
  return value;
}

export function turnSettingsKey(request: Record<string, unknown>): string {
  const result: Record<string, unknown> = {};
  for (const field of TURN_SETTINGS_KEY_FIELDS) {
    const rawValue = request[field];
    if (rawValue === null || rawValue === undefined) {
      continue;
    }
    const value = SORTED_ID_LIST_FIELDS.has(field)
      ? [...(rawValue as string[])].sort()
      : rawValue;
    const canonical = canonicalize(value);
    if (canonical !== undefined) {
      result[field] = canonical;
    }
  }
  return JSON.stringify(result);
}

export function decideSteer(
  item: SteerItemSummary,
  run: SteerRunSummary | null,
): PendingInputDisposition {
  if (run === null) {
    return { kind: "next_turn", reason: "no_active_run" };
  }
  if (item.holdCode !== null) {
    return { kind: "next_turn", reason: "held" };
  }
  if (item.authorUserId !== run.ownerUserId) {
    return { kind: "next_turn", reason: "not_run_owner" };
  }
  if (run.status !== "running") {
    return { kind: "next_turn", reason: "run_not_running" };
  }
  if (!run.userChat) {
    return { kind: "next_turn", reason: "run_not_user_chat" };
  }
  if (item.usesCommandOrSkill) {
    return { kind: "next_turn", reason: "uses_command_or_skill" };
  }
  const mentionsOutsideScope = item.mentionedSourceIds.some(
    (id) => !run.sourceScopeIds.includes(id),
  );
  if (item.settingsKey !== run.settingsKey || mentionsOutsideScope) {
    return { kind: "next_turn", reason: "settings_differ" };
  }
  if (
    item.estimatedTokens !== null &&
    run.usableInputTokens !== null &&
    item.estimatedTokens > run.usableInputTokens
  ) {
    return { kind: "next_turn", reason: "too_large" };
  }
  return { kind: "steer" };
}
