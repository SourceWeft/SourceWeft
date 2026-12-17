import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { AppleEnvironment } from "./types";

export type AppleSubscriptionRecord = {
  environment: AppleEnvironment;
  originalTransactionId: string;
  teamId: string;
  nextCheckAt: Date | null;
};

export type PendingAppleNotification = {
  id: string;
  /** Rises with every failed attempt. */
  attemptCount: number;
  payload: Record<string, unknown>;
};

export interface AppleStateStore {
  /** Runs one sync of a subscription at a time, across all instances. */
  withLock<T>(
    environment: AppleEnvironment,
    originalTransactionId: string,
    run: () => Promise<T>,
  ): Promise<T>;
  /** The organization's `appAccountToken`, created on first use. */
  accountToken(teamId: string): Promise<string>;
  teamByAccountToken(token: string): Promise<string | null>;
  getSubscription(
    environment: AppleEnvironment,
    originalTransactionId: string,
  ): Promise<AppleSubscriptionRecord | null>;
  saveSubscription(record: AppleSubscriptionRecord): Promise<void>;
  dueSubscriptions(
    now: Date,
    limit: number,
  ): Promise<AppleSubscriptionRecord[]>;
  pendingNotifications(limit: number): Promise<PendingAppleNotification[]>;
  /** Keeps the notification for another attempt. */
  failNotification(id: string, code: string): Promise<void>;
}

type SubscriptionRow = {
  environment: AppleEnvironment;
  original_transaction_id: string;
  team_id: string;
  next_check_at: Date | null;
};

const toRecord = (row: SubscriptionRow): AppleSubscriptionRecord => ({
  environment: row.environment,
  originalTransactionId: row.original_transaction_id,
  teamId: row.team_id,
  nextCheckAt: row.next_check_at,
});

/**
 * A lock holds one connection while the work inside it needs another. Capping
 * the locks one process holds keeps a burst from taking the whole pool.
 */
const MAX_HELD_LOCKS = 3;

export class PostgresAppleStateStore implements AppleStateStore {
  /** The last piece of work queued in this process for each subscription. */
  private readonly turns = new Map<string, Promise<void>>();
  private heldLocks = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly pool: Pool) {}

  private async reserveLock() {
    if (this.heldLocks < MAX_HELD_LOCKS) {
      this.heldLocks += 1;
      return;
    }
    // The slot is handed over in `freeLock`, so the count does not change.
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private freeLock() {
    const next = this.waiting.shift();
    if (next) next();
    else this.heldLocks -= 1;
  }

  async withLock<T>(
    environment: AppleEnvironment,
    originalTransactionId: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const key = `apple:${environment}:${originalTransactionId}`;
    // Wait for this process's own work on the same subscription first, so that
    // repeating one purchase cannot use up the slots everyone shares.
    const previous = this.turns.get(key) ?? Promise.resolve();
    let finish!: () => void;
    const turn = new Promise<void>((resolve) => (finish = resolve));
    this.turns.set(key, turn);
    await previous;
    try {
      await this.reserveLock();
      try {
        return await this.withDatabaseLock(key, run);
      } finally {
        this.freeLock();
      }
    } finally {
      if (this.turns.get(key) === turn) this.turns.delete(key);
      finish();
    }
  }

  private async withDatabaseLock<T>(key: string, run: () => Promise<T>) {
    const connection = await this.pool.connect();
    let broken: Error | undefined;
    // Nothing else listens while the connection waits for the work inside, and
    // an unheard error (the database restarting) would stop the process.
    const onError = (error: Error) => {
      broken = error;
    };
    connection.on("error", onError);
    try {
      await connection.query(
        "select pg_advisory_lock(hashtextextended($1, 0))",
        [key],
      );
      return await run();
    } finally {
      // A connection that cannot unlock is closed, which also frees the lock.
      await connection
        .query("select pg_advisory_unlock(hashtextextended($1, 0))", [key])
        .catch(onError);
      connection.off("error", onError);
      connection.release(broken);
    }
  }

  async accountToken(teamId: string) {
    // The no-op update makes the existing row come back from a conflict.
    const result = await this.pool.query<{ app_account_token: string }>(
      `insert into billing_apple_accounts (app_account_token, team_id)
       values ($1, $2)
       on conflict (team_id) do update set team_id = excluded.team_id
       returning app_account_token`,
      [randomUUID(), teamId],
    );
    return result.rows[0]!.app_account_token;
  }

  async teamByAccountToken(token: string) {
    const result = await this.pool.query<{ team_id: string }>(
      "select team_id from billing_apple_accounts where app_account_token = $1",
      [token],
    );
    return result.rows[0]?.team_id ?? null;
  }

  async getSubscription(
    environment: AppleEnvironment,
    originalTransactionId: string,
  ) {
    const result = await this.pool.query<SubscriptionRow>(
      `select environment, original_transaction_id, team_id, next_check_at
       from billing_apple_subscriptions
       where environment = $1 and original_transaction_id = $2`,
      [environment, originalTransactionId],
    );
    return result.rows[0] ? toRecord(result.rows[0]) : null;
  }

  async saveSubscription(record: AppleSubscriptionRecord) {
    await this.pool.query(
      `insert into billing_apple_subscriptions
         (environment, original_transaction_id, team_id, next_check_at)
       values ($1, $2, $3, $4)
       on conflict (environment, original_transaction_id) do update
         set team_id = excluded.team_id,
             next_check_at = excluded.next_check_at,
             updated_at = now()`,
      [
        record.environment,
        record.originalTransactionId,
        record.teamId,
        record.nextCheckAt,
      ],
    );
  }

  async dueSubscriptions(now: Date, limit: number) {
    const result = await this.pool.query<SubscriptionRow>(
      `select environment, original_transaction_id, team_id, next_check_at
       from billing_apple_subscriptions
       where next_check_at <= $1
       order by next_check_at
       limit $2`,
      [now, limit],
    );
    return result.rows.map(toRecord);
  }

  async pendingNotifications(limit: number) {
    // A failed receipt waits one more minute per attempt, up to an hour.
    const result = await this.pool.query<{
      id: string;
      attempt_count: number;
      payload: Record<string, unknown>;
    }>(
      `select id, attempt_count, payload
       from billing_webhook_events
       where provider = 'apple'
         and (status = 'received'
           or (status = 'failed'
             and updated_at < now() - least(attempt_count, 60) * interval '1 minute'))
       order by case when status = 'received' then 0 else 1 end, received_at
       limit $1`,
      [limit],
    );
    return result.rows.map((row) => ({
      id: row.id,
      attemptCount: row.attempt_count,
      payload: row.payload,
    }));
  }

  async failNotification(id: string, code: string) {
    await this.pool.query(
      `update billing_webhook_events
       set status = 'failed', attempt_count = attempt_count + 1,
           error_code = $2, error_message = $2, updated_at = now()
       where id = $1 and status in ('received', 'failed')`,
      [id, code],
    );
  }
}
