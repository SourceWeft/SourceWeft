import { expect, test, vi } from "vitest";
import {
  ApplePurchases,
  type AppStore,
  type AppStoreTransaction,
} from "../src/ui/apple-purchases";

const TOKEN = "7e3fb20b-4cdb-47cc-936d-99d65f608138";
const productIds = { monthly: "pro.monthly", yearly: "pro.yearly" };
const transaction = (id: string): AppStoreTransaction => ({
  transactionId: id,
  signedTransaction: `signed-${id}`,
});

/** StoreKit as far as this code sees it: it keeps what is not finished. */
function setup(outcomes: Record<string, string> = {}) {
  let held: AppStoreTransaction[] = [];
  const store = {
    products: vi.fn(async () => ({ products: [] })),
    purchase: vi.fn(async () => {
      held.push(transaction("1"));
      return { status: "purchased", transaction: transaction("1") };
    }),
    unfinished: vi.fn(async () => ({ transactions: [...held] })),
    finish: vi.fn(async (id: string) => {
      held = held.filter((item) => item.transactionId !== id);
    }),
    restore: vi.fn(async () => ({
      status: "restored",
      transactions: [...held],
    })),
    manageSubscriptions: vi.fn(async () => undefined),
  };
  const submit = vi.fn(
    async ({ signedTransactions }: { signedTransactions: string[] }) => ({
      results: signedTransactions.map((signed) => {
        const id = signed.replace("signed-", "");
        return {
          transactionId: id,
          outcome: (outcomes[id] ?? "active") as never,
        };
      }),
    }),
  );
  const onRecorded = vi.fn();
  const purchases = new ApplePurchases({
    store: store as unknown as AppStore,
    client: {
      createApplePurchaseIntent: async () => ({
        appAccountToken: TOKEN,
        productIds,
      }),
      submitAppleTransactions: submit,
    },
    onRecorded,
  });
  return {
    purchases,
    store,
    submit,
    onRecorded,
    hold: (...ids: string[]) => held.push(...ids.map(transaction)),
    held: () => held.map((item) => item.transactionId),
  };
}

test("a purchase names the account and is finished only after the server has it", async () => {
  const { purchases, store, submit, onRecorded, held } = setup();
  const order: string[] = [];
  submit.mockImplementationOnce(async () => {
    order.push(`reported, finished: ${store.finish.mock.calls.length}`);
    return { results: [{ transactionId: "1", outcome: "active" as never }] };
  });
  expect(await purchases.buy("pro.yearly")).toBe("active");
  expect(store.purchase).toHaveBeenCalledWith("pro.yearly", TOKEN);
  expect(order).toEqual(["reported, finished: 0"]);
  expect(held()).toEqual([]);
  expect(onRecorded).toHaveBeenCalledOnce();
});

test("Apple's sheet closed, or a request to a parent, reports nothing", async () => {
  for (const [status, result] of [
    ["cancelled", "cancelled"],
    ["pending", "ask_to_buy"],
  ]) {
    const { purchases, store, submit } = setup();
    store.purchase.mockResolvedValueOnce({ status } as never);
    expect(await purchases.buy("pro.yearly")).toBe(result);
    expect(submit).not.toHaveBeenCalled();
    expect(store.finish).not.toHaveBeenCalled();
  }
});

test.each([
  ["active", true, "active"],
  ["scheduled", true, "scheduled"],
  ["conflict", true, "conflict"],
  ["inactive", true, "inactive"],
  ["pending", false, "confirming"],
  ["other_account", false, "other_account"],
  ["rejected", false, "rejected"],
])("outcome %s: finished %s", async (outcome, finished, result) => {
  const { purchases, held, onRecorded } = setup({ "1": outcome });
  expect(await purchases.buy("pro.monthly")).toBe(result);
  expect(held()).toEqual(finished ? [] : ["1"]);
  expect(onRecorded).toHaveBeenCalledTimes(finished ? 1 : 0);
});

test("a payment the server could not take is kept and settled later", async () => {
  const { purchases, submit, held } = setup();
  submit.mockRejectedValueOnce(new Error("503"));
  expect(await purchases.buy("pro.yearly")).toBe("confirming");
  expect(held()).toEqual(["1"]);
  expect(await purchases.settle()).toBe("active");
  expect(held()).toEqual([]);
  expect(await purchases.settle()).toBe("none");
});

test("an unanswered report is not repeated on every return to the app, unless asked", async () => {
  vi.useFakeTimers();
  try {
    const { purchases, submit, hold } = setup({
      "1": "other_account",
      "2": "other_account",
    });
    hold("1");
    expect(await purchases.settle()).toBe("other_account");
    expect(await purchases.settle()).toBe("other_account");
    expect(submit).toHaveBeenCalledTimes(1);
    await purchases.settle(true);
    expect(submit).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    await purchases.settle();
    expect(submit).toHaveBeenCalledTimes(3);
    // A new purchase is never held back.
    hold("2");
    await purchases.settle();
    expect(submit).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});

test("two checks at once share one report", async () => {
  const { purchases, submit, hold } = setup();
  hold("1");
  await Promise.all([purchases.settle(true), purchases.settle(true)]);
  expect(submit).toHaveBeenCalledTimes(1);
});

test("many purchases go in batches of 20, and one failed finish stops nothing", async () => {
  const { purchases, store, submit, hold, held } = setup({ "3": "inactive" });
  hold(...Array.from({ length: 25 }, (_, index) => String(index + 1)));
  store.finish.mockRejectedValueOnce(new Error("busy"));
  expect(await purchases.settle()).toBe("active");
  expect(
    submit.mock.calls.map(([input]) => input.signedTransactions.length),
  ).toEqual([20, 5]);
  expect(held()).toEqual(["1"]);
});

test("restore reports what Apple returns, and a closed password prompt is no result", async () => {
  const { purchases, store, submit } = setup();
  expect(await purchases.restore()).toBe("none");
  store.restore.mockResolvedValueOnce({
    status: "cancelled",
    transactions: [],
  });
  expect(await purchases.restore()).toBe("cancelled");
  expect(submit).not.toHaveBeenCalled();
});

test("a restore the server could not confirm is reported again, though StoreKit holds nothing", async () => {
  const { purchases, store, submit } = setup();
  store.restore.mockResolvedValueOnce({
    status: "restored",
    transactions: [transaction("9")],
  });
  submit.mockRejectedValueOnce(new Error("503"));
  expect(await purchases.restore()).toBe("confirming");
  expect(await purchases.settle(true)).toBe("active");
  expect(submit).toHaveBeenCalledTimes(2);
  expect(await purchases.settle(true)).toBe("none");
});
