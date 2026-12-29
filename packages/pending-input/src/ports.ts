// The storage port type is added by a later task alongside the repository.

export type RunStarter = (input: {
  itemId: string;
  authorUserId: string;
  runKey: string;
  request: Record<string, unknown>;
}) => Promise<
  | { kind: "started"; runId: string }
  | { kind: "conflict" }
  | { kind: "rejected"; code: string }
>;

export type PendingInputNotifier = (input: {
  workspaceId: string;
  threadId: string;
}) => void;
