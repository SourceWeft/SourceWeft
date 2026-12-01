// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { mount, unmountAll } from "@/test/react";
import { useAdminPage } from "./use-admin-page";

type Answer = { items: string[]; total: number; pageSize: number };

afterEach(unmountAll);

const answer = (items: string[], total = items.length): Answer => ({
  items,
  total,
  pageSize: 20,
});

function deferred() {
  let resolve!: (value: Answer) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Answer>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

type Input = Parameters<typeof useAdminPage<Answer>>[0];

/** Mounts the hook; `state()` is what it last returned. */
async function render(input: Input) {
  let state!: ReturnType<typeof useAdminPage<Answer>>;
  function Harness(props: Input) {
    state = useAdminPage(props);
    return null;
  }
  const element = (props: Input) => (
    <StrictMode>
      <Harness {...props} />
    </StrictMode>
  );
  const handle = await mount(element(input));
  return {
    state: () => state,
    rerender: (next: Input) => handle.render(element(next)),
    unmount: handle.unmount,
  };
}

test("is busy until the answer, then returns it", async () => {
  const first = deferred();
  const fetch = () => first.promise;
  const hook = await render({ page: 1, fetch, onPastEnd: vi.fn() });
  expect(hook.state()).toMatchObject({ data: null, busy: true, error: null });

  await act(async () => first.resolve(answer(["a"])));

  expect(hook.state()).toMatchObject({
    data: answer(["a"]),
    busy: false,
    error: null,
  });
});

test("does not reload for a new onPastEnd alone", async () => {
  const fetch = vi.fn(async () => answer(["a"]));
  const hook = await render({ page: 1, fetch, onPastEnd: () => {} });
  const calls = fetch.mock.calls.length;

  await hook.rerender({ page: 1, fetch, onPastEnd: () => {} });

  expect(fetch).toHaveBeenCalledTimes(calls);
});

test("drops an older answer that arrives after a newer one", async () => {
  const older = deferred();
  const newer = deferred();
  const onPastEnd = vi.fn();
  const hook = await render({
    page: 1,
    fetch: () => older.promise,
    onPastEnd,
  });
  await hook.rerender({ page: 2, fetch: () => newer.promise, onPastEnd });

  await act(async () => newer.resolve(answer(["new"], 40)));
  await act(async () => older.resolve(answer(["old"])));

  expect(hook.state()).toMatchObject({
    data: answer(["new"], 40),
    busy: false,
  });
});

test("reports an empty page past the end and stays busy", async () => {
  const onPastEnd = vi.fn();
  const fetch = async () => answer([], 41);
  const hook = await render({ page: 9, fetch, onPastEnd });

  expect(onPastEnd).toHaveBeenCalledWith(3);
  expect(hook.state()).toMatchObject({ data: null, busy: true, error: null });
});

test("shows an empty list as it is", async () => {
  const onPastEnd = vi.fn();
  const fetch = async () => answer([], 0);
  const hook = await render({ page: 3, fetch, onPastEnd });

  expect(onPastEnd).not.toHaveBeenCalled();
  expect(hook.state()).toMatchObject({ data: answer([], 0), busy: false });
});

test("returns a rejection as the error, which reload clears", async () => {
  const failure = new Error("nope");
  const retry = deferred();
  let failing = true;
  const fetch = () => (failing ? Promise.reject(failure) : retry.promise);
  const hook = await render({ page: 1, fetch, onPastEnd: vi.fn() });
  expect(hook.state()).toMatchObject({ error: failure, busy: false });

  failing = false;
  await act(async () => void hook.state().reload());
  expect(hook.state()).toMatchObject({ error: null, busy: true });

  await act(async () => retry.resolve(answer(["a"])));
  expect(hook.state()).toMatchObject({
    data: answer(["a"]),
    error: null,
    busy: false,
  });
});

test("a reload taken earlier loads what is asked for now", async () => {
  const older = vi.fn(async () => answer(["old"], 40));
  const newer = vi.fn(async () => answer(["new"], 40));
  const onPastEnd = vi.fn();
  const hook = await render({ page: 1, fetch: older, onPastEnd });
  // As held by a caller that awaits a slow action while the page changes.
  const { reload } = hook.state();
  await hook.rerender({ page: 2, fetch: newer, onPastEnd });
  older.mockClear();
  newer.mockClear();

  await act(async () => reload());

  expect(older).not.toHaveBeenCalled();
  expect(newer).toHaveBeenCalledTimes(1);
  expect(hook.state()).toMatchObject({
    data: answer(["new"], 40),
    busy: false,
  });
});

test("update changes the shown page without loading it again", async () => {
  const first = deferred();
  const fetch = vi.fn(() => first.promise);
  const hook = await render({ page: 1, fetch, onPastEnd: vi.fn() });

  // Nothing to change before the first answer.
  await act(async () => hook.state().update(() => answer(["early"])));
  expect(hook.state().data).toBeNull();

  await act(async () => first.resolve(answer(["a"])));
  const calls = fetch.mock.calls.length;
  await act(async () =>
    hook.state().update((data) => ({ ...data, items: ["b"] })),
  );

  expect(hook.state().data).toEqual(answer(["b"], 1));
  expect(fetch).toHaveBeenCalledTimes(calls);
});

test("applies nothing after unmount", async () => {
  const late = deferred();
  const onPastEnd = vi.fn();
  const fetch = vi.fn(() => late.promise);
  const hook = await render({ page: 9, fetch, onPastEnd });
  const { reload } = hook.state();
  await hook.unmount();
  const calls = fetch.mock.calls.length;

  // Neither the answer on its way nor a reload that comes after, such as one
  // following a slow action, may move the caller.
  await act(async () => late.resolve(answer([], 41)));
  await act(async () => reload());

  expect(onPastEnd).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(calls);
});
