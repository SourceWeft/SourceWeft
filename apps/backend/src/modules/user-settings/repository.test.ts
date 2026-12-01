import { beforeEach, expect, test, vi } from "vitest";

const query = vi.hoisted(() => vi.fn());
vi.mock("@sourceweft/db", () => ({ database: { query } }));

import { userSettingsRepository } from "./repository";

// Only what gets bound: the merge itself is repository.database.test.ts.
beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [{ settings: {} }] });
});

test("a section absent from the patch is bound as SQL NULL", async () => {
  await userSettingsRepository.patchAppearance("user-1", {
    memory: { enabled: false },
  });
  expect(query.mock.calls[0]![1]).toEqual([
    "user-1",
    null,
    '{"enabled":false}',
  ]);

  await userSettingsRepository.patchAppearance("user-1", {
    appearance: { theme: "dark" },
  });
  expect(query.mock.calls[1]![1]).toEqual(["user-1", '{"theme":"dark"}', null]);
});
