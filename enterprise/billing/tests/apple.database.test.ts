import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, test } from "vitest";
import { NoopBillingProvider } from "../src/server/providers/noop-provider";
import { AppleSubscriptionService } from "../src/server/providers/apple/service";
import { PostgresAppleStateStore } from "../src/server/providers/apple/state";
import type { AppleTransaction } from "../src/server/providers/apple/types";
import { BillingService } from "../src/server/service";
import { PostgresBillingStore } from "../src/server/store";
import {
  appleConfig,
  appleRuntimeConfig,
  appleTransaction,
  FakeAppleGateway,
} from "./apple-fixtures";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const PRO_CREDITS =
  appleRuntimeConfig.planQuotas.individual_pro!.monthlyCreditsGrant;
const FREE_CREDITS =
  appleRuntimeConfig.planQuotas.individual_free!.monthlyCreditsGrant;

describe("Apple subscriptions on PostgreSQL", () => {
  let pool: Pool;
  let gateway: FakeAppleGateway;
  let alerts: Array<{ alertKey: string; level: string }>;
  /** Organization id to its members; removing the entry deletes the account. */
  const members = new Map<string, string[]>();
  const created: string[] = [];
  let store: PostgresBillingStore;
  let state: PostgresAppleStateStore;
  let billing: BillingService;

  const logger = { info() {}, warn() {}, error() {} };
  const instance = () =>
    new AppleSubscriptionService({
      config: appleConfig,
      gateway,
      state,
      store,
      billing,
      logger,
      alerts: {
        async trigger(alert) {
          alerts.push(alert);
        },
        async resolve() {},
      },
    });

  beforeAll(() => {
    const url = process.env.DATABASE_URL;
    assert.ok(
      url && /^\/sourceweft_billing_test/.test(new URL(url).pathname),
      "Use an isolated billing test database",
    );
    pool = new Pool({ connectionString: url, max: 8 });
    store = new PostgresBillingStore(pool, {
      async listTeamMemberUserIds(teamId) {
        return members.get(teamId) ?? [];
      },
      async countTeamMembers(teamId) {
        return (members.get(teamId) ?? []).length;
      },
      async countPendingTeamInvitations() {
        return 0;
      },
    });
    state = new PostgresAppleStateStore(pool);
  });

  beforeEach(() => {
    gateway = new FakeAppleGateway();
    alerts = [];
    billing = new BillingService(
      store,
      appleRuntimeConfig,
      new NoopBillingProvider(),
      {
        async trigger(alert) {
          alerts.push(alert);
        },
        async resolve() {},
      },
    );
  });

  afterAll(async () => {
    for (const table of [
      "usage_ledgers",
      "billing_accounts",
      "billing_orders",
      "subscriptions",
      "billing_subscription_bindings",
      "billing_apple_accounts",
      "billing_apple_subscriptions",
      "billing_webhook_events",
    ])
      await pool.query(`delete from ${table} where team_id = any($1)`, [
        created,
      ]);
    await pool.end();
  });

  async function newAccount() {
    const buyer = { teamId: `apple_${randomUUID()}`, userId: randomUUID() };
    members.set(buyer.teamId, [buyer.userId]);
    created.push(buyer.teamId);
    await billing.ensureBillingAccount(buyer.teamId, buyer.userId);
    return buyer;
  }
  type Buyer = Awaited<ReturnType<typeof newAccount>>;

  const claim = async (buyer: Buyer, transaction: AppleTransaction) =>
    (await instance().claim([gateway.sign(transaction)], buyer))[0]!.outcome;
  const account = async (buyer: Buyer) =>
    (await store.getAccount(buyer.teamId, buyer.userId))!;
  const plan = (buyer: Buyer) => store.getSubscriptionByTeam(buyer.teamId);
  const nextCheck = async (transaction: AppleTransaction) =>
    (await state.getSubscription(
      transaction.environment,
      transaction.originalTransactionId,
    ))!.nextCheckAt;
  async function orders(buyer: Buyer) {
    const result = await pool.query(
      "select * from billing_orders where team_id = $1 order by created_at",
      [buyer.teamId],
    );
    return result.rows;
  }
  /** Positive monthly credit grants of the Pro size since the account began. */
  async function proGrants(buyer: Buyer) {
    const result = await pool.query(
      "select count(*)::int as n from usage_ledgers where team_id = $1 and event_type = 'grant' and unit_type = 'credit' and delta = $2",
      [buyer.teamId, PRO_CREDITS],
    );
    return result.rows[0].n as number;
  }
  const notify = (
    transaction: AppleTransaction | null,
    type = "DID_RENEW",
    id: string = randomUUID(),
  ) =>
    instance().receive(
      gateway.sign({
        id,
        environment: transaction?.environment ?? "production",
        type,
        subtype: null,
        transaction,
      }),
    );
  async function purchase(
    buyer: Buyer,
    overrides: Partial<AppleTransaction> = {},
  ) {
    const { appAccountToken } = await instance().purchaseIntent(buyer.teamId);
    return gateway.set(
      appleTransaction({
        originalTransactionId: randomUUID(),
        appAccountToken,
        ...overrides,
      }),
    );
  }
  async function creemPlan(buyer: Buyer, status: "active" | "expired") {
    await store.runInTransaction((client) =>
      billing["subscriptionService"].applySubscriptionSnapshotLocked(
        {
          teamId: buyer.teamId,
          provider: "creem",
          planFamily: "individual_pro",
          status,
          billingInterval: "monthly",
          currentPeriodStart: new Date(Date.now() - DAY).toISOString(),
          currentPeriodEnd: new Date(Date.now() + 29 * DAY).toISOString(),
          externalCustomerId: "cus",
          externalSubscriptionId: `creem_${buyer.teamId}`,
          externalProductId: "prod",
          cancelAtPeriodEnd: false,
          metadata: { paymentEnvironment: "test" },
          seatCount: 1,
        },
        client,
        status === "active",
      ),
    );
  }

  test("a purchase grants Pro once, however often and wherever it is reported", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await notify(bought, "SUBSCRIBED");
    const outcomes = await Promise.all([
      claim(buyer, bought),
      claim(buyer, bought),
      instance().drain(),
      instance().drain(),
    ]);
    assert.deepEqual(outcomes.slice(0, 2), ["active", "active"]);
    assert.equal(await claim(buyer, bought), "active");

    const current = (await plan(buyer))!;
    assert.equal(current.provider, "apple");
    assert.equal(current.status, "active");
    assert.equal(current.confirmedPeriodEnd, bought.expiresAt!.toISOString());
    assert.equal((await account(buyer)).planFamily, "individual_pro");
    assert.equal((await account(buyer)).monthlyCreditsBalance, PRO_CREDITS);
    assert.equal(await proGrants(buyer), 1);

    const [order, ...others] = await orders(buyer);
    assert.equal(others.length, 0);
    assert.equal(order.status, "fulfilled");
    assert.equal(order.amount_total, 990);
    assert.equal(order.currency, "usd");
    assert.equal(
      (await nextCheck(bought))!.getTime(),
      bought.expiresAt!.getTime() + 60_000,
    );
  });

  test("a notification alone is enough, and a repeated one is stored once", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    const id = randomUUID();
    await notify(bought, "SUBSCRIBED", id);
    await notify(bought, "SUBSCRIBED", id);
    await instance().drain();
    assert.equal((await account(buyer)).planFamily, "individual_pro");
    const receipts = await pool.query(
      "select status, team_id, payload from billing_webhook_events where provider = 'apple' and provider_event_id = $1",
      [`production:${id}`],
    );
    assert.equal(receipts.rows.length, 1);
    assert.equal(receipts.rows[0].status, "processed");
    assert.equal(receipts.rows[0].team_id, buyer.teamId);
  });

  test("an early renewal keeps this period's credits until the new one starts", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await claim(buyer, bought);
    const spent = await account(buyer);
    await pool.query(
      "update billing_accounts set monthly_credits_balance = 5 where team_id = $1",
      [buyer.teamId],
    );
    const renewal = gateway.set({
      ...bought,
      transactionId: randomUUID(),
      purchasedAt: new Date(Date.now() + HOUR),
      expiresAt: new Date(Date.now() + 31 * DAY),
    });
    await notify(renewal);
    await instance().drain();
    assert.equal((await account(buyer)).monthlyCreditsBalance, 5);
    assert.equal((await account(buyer)).cycleEndAt, spent.cycleEndAt);
    assert.equal(
      (await nextCheck(renewal))!.getTime(),
      renewal.purchasedAt.getTime(),
    );

    // The same renewal once its period has started, found by the schedule alone.
    gateway.set({ ...renewal, purchasedAt: new Date(Date.now() - 1_000) });
    await pool.query(
      "update billing_apple_subscriptions set next_check_at = now() - interval '1 second' where team_id = $1",
      [buyer.teamId],
    );
    await instance().drain();
    assert.equal((await account(buyer)).monthlyCreditsBalance, PRO_CREDITS);
    assert.equal(await proGrants(buyer), 2);
    assert.equal((await orders(buyer)).length, 1);
  });

  test("turning off renewal keeps Pro and shows that it ends", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await claim(buyer, bought);
    gateway.set(bought, "active", false);
    await notify(bought, "DID_CHANGE_RENEWAL_STATUS");
    await instance().drain();
    assert.equal((await plan(buyer))!.cancelAtPeriodEnd, true);
    assert.equal((await account(buyer)).planFamily, "individual_pro");
    assert.equal(await proGrants(buyer), 1);
  });

  test("expiry returns to Free; buying again later starts Pro again", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await claim(buyer, bought);
    gateway.finish(bought);
    await notify(bought, "EXPIRED");
    await instance().drain();
    assert.equal((await plan(buyer))!.status, "expired");
    assert.equal((await account(buyer)).planFamily, "individual_free");
    assert.equal((await account(buyer)).monthlyCreditsBalance, FREE_CREDITS);
    assert.equal(await nextCheck(bought), null);
    assert.equal(await claim(buyer, bought), "inactive");

    // Apple keeps the original id. Done in iOS Settings, so no app report.
    const again = gateway.set({
      ...bought,
      transactionId: randomUUID(),
      purchasedAt: new Date(Date.now() - 1_000),
    });
    await notify(again, "SUBSCRIBED");
    await instance().drain();
    assert.equal((await plan(buyer))!.status, "active");
    assert.equal((await account(buyer)).planFamily, "individual_pro");
    assert.equal((await orders(buyer)).length, 2);
  });

  test("a failed renewal pauses Pro, blocks a second plan, and recovers", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await claim(buyer, bought);
    const ended = { ...bought, expiresAt: new Date(Date.now() - 1_000) };
    gateway.set(ended, "billing_retry");
    await notify(ended, "DID_FAIL_TO_RENEW");
    await instance().drain();
    assert.equal((await plan(buyer))!.status, "unpaid");
    assert.equal((await account(buyer)).planFamily, "individual_free");
    await assert.rejects(instance().purchaseIntent(buyer.teamId), {
      code: "SUBSCRIPTION_ALREADY_ACTIVE",
    });
    assert.ok((await nextCheck(bought))!.getTime() > Date.now());

    const recovered = gateway.set({
      ...bought,
      transactionId: randomUUID(),
      purchasedAt: new Date(Date.now() - 500),
      expiresAt: new Date(Date.now() + 30 * DAY),
    });
    await notify(recovered);
    await instance().drain();
    assert.equal((await plan(buyer))!.status, "active");
    assert.equal((await account(buyer)).planFamily, "individual_pro");
  });

  test("a refund ends Pro and raises an alert; a reversed refund restores it", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await claim(buyer, bought);
    const refunded = { ...bought, revokedAt: new Date() };
    gateway.set(refunded, "revoked", false);
    await notify(refunded, "REFUND");
    await instance().drain();
    assert.equal((await plan(buyer))!.status, "canceled");
    assert.equal((await account(buyer)).planFamily, "individual_free");
    assert.ok(alerts.some((alert) => alert.alertKey.endsWith(buyer.teamId)));

    gateway.set(bought);
    await notify(bought, "REFUND_REVERSED");
    await instance().drain();
    assert.equal((await plan(buyer))!.status, "active");
    assert.equal((await account(buyer)).planFamily, "individual_pro");
  });

  test("a refund of an earlier period only raises an alert", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await claim(buyer, bought);
    await notify(
      { ...bought, transactionId: randomUUID(), revokedAt: new Date() },
      "REFUND",
    );
    await instance().drain();
    assert.equal((await plan(buyer))!.status, "active");
    assert.equal((await account(buyer)).planFamily, "individual_pro");
    assert.ok(alerts.some((alert) => alert.alertKey.endsWith(buyer.teamId)));
  });

  test("monthly to yearly follows the product of the new period", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer, {
      purchasedAt: new Date(Date.now() - 2 * DAY),
    });
    await claim(buyer, bought);
    const yearly = gateway.set({
      ...bought,
      transactionId: randomUUID(),
      productId: "pro.yearly",
      purchasedAt: new Date(Date.now() - 1_000),
      expiresAt: new Date(Date.now() + 365 * DAY),
    });
    await notify(yearly);
    await instance().drain();
    assert.equal((await plan(buyer))!.billingInterval, "yearly");
    const after = await account(buyer);
    assert.ok(Date.parse(after.cycleEndAt) < Date.now() + 32 * DAY);
    assert.equal(after.monthlyCreditsBalance, PRO_CREDITS);
  });

  test("a purchase is never moved to another live account", async () => {
    const owner = await newAccount();
    const other = await newAccount();
    const bought = await purchase(owner);
    await claim(owner, bought);
    assert.equal(await claim(other, bought), "other_account");
    assert.equal((await account(other)).planFamily, "individual_free");
    assert.equal((await plan(owner))!.status, "active");

    // Also without a token on the purchase: the first report decides.
    const loose = gateway.set(
      appleTransaction({ originalTransactionId: randomUUID() }),
    );
    const first = await newAccount();
    assert.equal(await claim(first, loose), "active");
    assert.equal(await claim(other, loose), "other_account");
  });

  test("after its account is deleted, a purchase can be restored to a new one", async () => {
    const old = await newAccount();
    const bought = await purchase(old);
    await claim(old, bought);
    members.delete(old.teamId);
    const fresh = await newAccount();
    assert.equal(await claim(fresh, bought), "active");
    assert.equal((await account(fresh)).planFamily, "individual_pro");
    assert.equal((await plan(old))!.status, "canceled");

    // Renewals still carry the old account's token.
    const renewal = gateway.set({
      ...bought,
      transactionId: randomUUID(),
      purchasedAt: new Date(Date.now() - 1_000),
      expiresAt: new Date(Date.now() + 31 * DAY),
    });
    await notify(renewal);
    await instance().drain();
    assert.equal(
      (await plan(fresh))!.confirmedPeriodEnd,
      renewal.expiresAt!.toISOString(),
    );
  });

  test("one Apple ID, two accounts: buying again belongs to the new buyer", async () => {
    const first = await newAccount();
    const second = await newAccount();
    const bought = await purchase(first);
    await claim(first, bought);
    gateway.finish(bought);
    await notify(bought, "EXPIRED");
    await instance().drain();

    const { appAccountToken } = await instance().purchaseIntent(second.teamId);
    const again = gateway.set({
      ...bought,
      transactionId: randomUUID(),
      appAccountToken,
      purchasedAt: new Date(Date.now() - 1_000),
    });
    assert.equal(await claim(second, again), "active");
    assert.equal((await account(second)).planFamily, "individual_pro");
    assert.equal((await account(first)).planFamily, "individual_free");
  });

  test("a plan paid elsewhere blocks Apple, and Apple takes over when it ends", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await creemPlan(buyer, "active");
    await assert.rejects(instance().purchaseIntent(buyer.teamId), {
      code: "SUBSCRIPTION_ALREADY_ACTIVE",
    });
    assert.equal(await claim(buyer, bought), "conflict");
    assert.equal((await plan(buyer))!.provider, "creem");
    assert.ok(
      alerts.some((alert) =>
        alert.alertKey.startsWith("billing:order-fulfillment:"),
      ),
    );
    // The general order retry must leave this order to the Apple sync.
    await pool.query(
      "update billing_orders set next_retry_at = null where team_id = $1",
      [buyer.teamId],
    );
    assert.ok(
      !(await store.listRetryableOrders({ limit: 100 })).some(
        (order) => order.teamId === buyer.teamId,
      ),
    );

    await creemPlan(buyer, "expired");
    await pool.query(
      "update billing_apple_subscriptions set next_check_at = now() - interval '1 second' where team_id = $1",
      [buyer.teamId],
    );
    await instance().drain();
    assert.equal((await plan(buyer))!.provider, "apple");
    assert.equal((await account(buyer)).planFamily, "individual_pro");
    assert.equal((await orders(buyer)).length, 1);
  });

  test("Apple, then Creem, then Apple again with the same original id", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await claim(buyer, bought);
    gateway.finish(bought);
    assert.equal(await claim(buyer, bought), "inactive");
    await creemPlan(buyer, "active");
    assert.equal((await plan(buyer))!.provider, "creem");
    // A late word about the ended Apple plan leaves the Creem plan alone.
    await notify(bought, "EXPIRED");
    await instance().drain();
    assert.equal((await plan(buyer))!.status, "active");
    await creemPlan(buyer, "expired");

    const again = gateway.set({
      ...bought,
      transactionId: randomUUID(),
      purchasedAt: new Date(Date.now() - 1_000),
    });
    assert.equal(await claim(buyer, again), "active");
    assert.equal((await plan(buyer))!.provider, "apple");
  });

  test("a sandbox purchase is marked, and never replaces a paid plan", async () => {
    const tester = await newAccount();
    const trial = await purchase(tester, { environment: "sandbox" });
    assert.equal(await claim(tester, trial), "active");
    assert.equal((await plan(tester))!.metadata.paymentEnvironment, "sandbox");
    assert.equal(
      (await orders(tester))[0].metadata.paymentEnvironment,
      "sandbox",
    );

    const buyer = await newAccount();
    const paid = await purchase(buyer);
    await claim(buyer, paid);
    const sandbox = gateway.set({ ...paid, environment: "sandbox" });
    assert.equal(await claim(buyer, sandbox), "conflict");
    assert.equal(
      (await plan(buyer))!.metadata.paymentEnvironment,
      "production",
    );
  });

  test("nothing is granted while Apple is unreachable; the schedule finishes it", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await notify(bought, "SUBSCRIBED");
    gateway.offline = true;
    await assert.rejects(claim(buyer, bought), { code: "APPLE_UNAVAILABLE" });
    await instance().drain();
    assert.equal(await plan(buyer), null);
    const failed = await pool.query(
      "select id, status, error_code from billing_webhook_events where external_subscription_id = $1",
      [bought.originalTransactionId],
    );
    assert.equal(failed.rows[0].status, "failed");
    assert.equal(failed.rows[0].error_code, "APPLE_UNAVAILABLE");

    gateway.offline = false;
    await pool.query(
      "update billing_webhook_events set updated_at = now() - interval '1 hour' where id = $1",
      [failed.rows[0].id],
    );
    await instance().drain();
    assert.equal((await plan(buyer))!.status, "active");
  });

  test("a lost expiry notification is caught by the schedule", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await claim(buyer, bought);
    gateway.finish(bought);
    await pool.query(
      "update billing_apple_subscriptions set next_check_at = now() - interval '1 second' where team_id = $1",
      [buyer.teamId],
    );
    await instance().drain();
    assert.equal((await account(buyer)).planFamily, "individual_free");
  });

  test("purchases we cannot verify, do not sell, or cannot place grant nothing", async () => {
    const buyer = await newAccount();
    const other = await purchase(buyer, { productId: "something.else" });
    const shared = await purchase(buyer, { familyShared: true });
    const unknown = appleTransaction({ originalTransactionId: randomUUID() });
    const results = await instance().claim(
      ["forged", ...[other, shared, unknown].map((t) => gateway.sign(t))],
      buyer,
    );
    assert.deepEqual(
      results.map((result) => result.outcome),
      ["rejected", "rejected", "rejected", "pending"],
    );
    assert.equal(await plan(buyer), null);
    assert.equal((await orders(buyer)).length, 0);

    const stray = gateway.set(
      appleTransaction({
        originalTransactionId: randomUUID(),
        appAccountToken: randomUUID(),
      }),
    );
    await notify(stray, "SUBSCRIBED");
    await notify(null, "TEST");
    await instance().drain();
    const ignored = await pool.query(
      "select status, error_code from billing_webhook_events where external_subscription_id = $1",
      [stray.originalTransactionId],
    );
    assert.deepEqual(ignored.rows, [
      { status: "ignored", error_code: "APPLE_PURCHASE_UNCLAIMED" },
    ]);
    await pool.query(
      "delete from billing_webhook_events where provider = 'apple' and team_id is null",
    );
  });

  test("a purchase Apple does not list yet is kept until it does", async () => {
    const buyer = await newAccount();
    const { appAccountToken } = await instance().purchaseIntent(buyer.teamId);
    const bought = appleTransaction({
      originalTransactionId: randomUUID(),
      appAccountToken,
    });
    const event = () =>
      pool
        .query(
          "select id, status, error_code from billing_webhook_events where external_subscription_id = $1",
          [bought.originalTransactionId],
        )
        .then((result) => result.rows[0]);
    const retry = async (attempts: number) => {
      await pool.query(
        "update billing_webhook_events set attempt_count = $2, updated_at = now() - interval '2 hours' where id = $1",
        [(await event()).id, attempts],
      );
      await instance().drain();
    };
    await notify(bought, "SUBSCRIBED");
    await instance().drain();
    assert.equal(await claim(buyer, bought), "pending");
    assert.equal((await event()).status, "failed");
    assert.equal(alerts.length, 0);

    gateway.set(bought);
    await retry(1);
    assert.equal((await event()).status, "processed");
    assert.equal((await account(buyer)).planFamily, "individual_pro");

    // One that never appears raises an alert, and is dropped after some days.
    const ghost = appleTransaction({ originalTransactionId: randomUUID() });
    bought.originalTransactionId = ghost.originalTransactionId;
    await notify(ghost, "SUBSCRIBED");
    await retry(4);
    assert.equal((await event()).status, "failed");
    assert.ok(
      alerts.some((alert) => alert.alertKey === "billing:apple-notifications"),
    );
    await retry(99);
    assert.deepEqual((await event()).status, "ignored");
    await pool.query("delete from billing_webhook_events where id = $1", [
      (await event()).id,
    ]);
  });

  test("a period already paid is kept, and can be extended", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    await claim(buyer, bought);
    await pool.query(
      "update billing_accounts set monthly_credits_balance = 7 where team_id = $1",
      [buyer.teamId],
    );
    // Apple tries the renewal and fails while the paid period is still running.
    for (const status of ["billing_retry", "grace_period", "active"] as const) {
      gateway.set(bought, status);
      assert.equal(await claim(buyer, bought), "active");
      assert.equal((await account(buyer)).planFamily, "individual_pro");
    }
    const extended = gateway.set({
      ...bought,
      expiresAt: new Date(bought.expiresAt!.getTime() + 10 * DAY),
    });
    assert.equal(await claim(buyer, extended), "active");
    const after = await account(buyer);
    assert.equal(
      (await plan(buyer))!.confirmedPeriodEnd,
      extended.expiresAt!.toISOString(),
    );
    assert.equal(
      new Date(after.cycleEndAt).getTime(),
      extended.expiresAt!.getTime(),
    );
    assert.equal(after.monthlyCreditsBalance, 7);
    assert.equal(await proGrants(buyer), 1);
  });

  test("an early renewal by another account leaves the running period alone", async () => {
    const first = await newAccount();
    const second = await newAccount();
    const bought = await purchase(first);
    await claim(first, bought);
    const { appAccountToken } = await instance().purchaseIntent(second.teamId);
    const renewal = gateway.set({
      ...bought,
      transactionId: randomUUID(),
      appAccountToken,
      purchasedAt: new Date(Date.now() + HOUR),
      expiresAt: new Date(Date.now() + 31 * DAY),
    });
    assert.equal(await claim(second, renewal), "scheduled");
    assert.equal((await account(first)).planFamily, "individual_pro");
    assert.equal(
      (await nextCheck(renewal))!.getTime(),
      renewal.purchasedAt.getTime(),
    );

    gateway.set({ ...renewal, purchasedAt: new Date(Date.now() - 1_000) });
    await pool.query(
      "update billing_apple_subscriptions set next_check_at = now() - interval '1 second' where original_transaction_id = $1",
      [bought.originalTransactionId],
    );
    await instance().drain();
    assert.equal((await account(first)).planFamily, "individual_free");
    assert.equal((await account(second)).planFamily, "individual_pro");
  });

  test("repeating one purchase neither floods Apple nor delays other buyers", async () => {
    const noisy = await newAccount();
    const other = await newAccount();
    const repeated = await purchase(noisy);
    const wanted = await purchase(other);
    gateway.beforeAnswer = () =>
      new Promise((resolve) => setTimeout(resolve, 100));
    const service = instance();
    const done: string[] = [];
    const flood = Array.from({ length: 40 }, () =>
      service
        .claim([gateway.sign(repeated)], noisy)
        .then(() => done.push("noisy")),
    );
    await Promise.all([
      ...flood,
      service
        .claim([gateway.sign(wanted)], other)
        .then(() => done.push("other")),
    ]);
    // One sync that started and at most one more shared by everybody else.
    assert.ok(gateway.requests <= 3, `${gateway.requests} requests`);
    assert.equal((await account(other)).planFamily, "individual_pro");
  });

  test("a report made while a sync is running is not answered from its result", async () => {
    const buyer = await newAccount();
    const bought = await purchase(buyer);
    const service = instance();
    let answered!: () => void;
    const asked = new Promise<void>((resolve) => {
      gateway.beforeAnswer = async () => {
        gateway.beforeAnswer = undefined;
        resolve();
        await new Promise<void>((release) => (answered = release));
      };
    });
    const first = service.sync("production", bought.originalTransactionId);
    await asked;
    const second = service.sync("production", bought.originalTransactionId);
    answered();
    await Promise.all([first, second]);
    assert.equal(gateway.requests, 2);
  });

  test("a slow Apple ends the pass early and leaves the rest for the next", async () => {
    const buyers = await Promise.all([newAccount(), newAccount()]);
    for (const buyer of buyers)
      await notify(await purchase(buyer), "SUBSCRIBED");
    const realNow = Date.now;
    gateway.beforeAnswer = async () => {
      Date.now = () => realNow() + 31_000;
    };
    try {
      await instance().drain();
    } finally {
      Date.now = realNow;
    }
    assert.equal(gateway.requests, 1);
    gateway.beforeAnswer = undefined;
    await instance().drain();
    for (const buyer of buyers)
      assert.equal((await account(buyer)).planFamily, "individual_pro");
  });

  test("a lost database connection fails the work without stopping the process", async () => {
    const id = randomUUID();
    const key = `apple:production:${id}`;
    const unheard: unknown[] = [];
    const listen = (error: unknown) => unheard.push(error);
    process.on("uncaughtException", listen);
    try {
      await state.withLock("production", id, async () => {
        const killed = await pool.query(
          `select pg_terminate_backend(pid) from pg_locks
           where locktype = 'advisory' and granted
             and (classid::bigint << 32 | objid::bigint) = hashtextextended($1, 0)`,
          [key],
        );
        assert.equal(killed.rows.length, 1);
        await new Promise((resolve) => setTimeout(resolve, 200));
      });
    } finally {
      process.off("uncaughtException", listen);
    }
    assert.deepEqual(unheard, []);
    assert.equal(
      await state.withLock("production", id, async () => "ok"),
      "ok",
    );
  });

  test("a subscription is synced by one instance at a time", async () => {
    const id = randomUUID();
    const events: string[] = [];
    const hold = (locks: PostgresAppleStateStore, name: string) =>
      locks.withLock("production", id, async () => {
        events.push(`${name} in`);
        await new Promise((resolve) => setTimeout(resolve, 150));
        events.push(`${name} out`);
      });
    // Two stores, as two processes have.
    await Promise.all([
      hold(state, "a"),
      hold(new PostgresAppleStateStore(pool), "b"),
    ]);
    const first = events[0]!.slice(0, 1);
    const second = first === "a" ? "b" : "a";
    assert.deepEqual(events, [
      `${first} in`,
      `${first} out`,
      `${second} in`,
      `${second} out`,
    ]);

    // More work than the pool has connections still finishes.
    await Promise.all(
      Array.from({ length: 20 }, () =>
        state.withLock("production", randomUUID(), () =>
          pool.query("select 1"),
        ),
      ),
    );
  });

  test("an account keeps one purchase token", async () => {
    const buyer = await newAccount();
    const [first, second] = await Promise.all([
      state.accountToken(buyer.teamId),
      state.accountToken(buyer.teamId),
    ]);
    assert.equal(first, second);
    assert.equal(await state.teamByAccountToken(first), buyer.teamId);
  });
});
