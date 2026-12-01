// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { mountWithIntl, unmountAll } from "@/test/react";
import { AdminDataTable } from "./admin-data-table";

afterEach(unmountAll);

test("offers no sorting to a list that does not sort", async () => {
  const { container } = await mountWithIntl(
    <AdminDataTable
      busy={false}
      columns={[
        {
          id: "name",
          header: "Name",
          sortable: true,
          cell: (row: { name: string }) => row.name,
        },
      ]}
      empty="Nothing"
      getRowId={(row) => row.name}
      onPage={vi.fn()}
      onPageSize={vi.fn()}
      page={1}
      pageSize={20}
      rows={[{ name: "Ada" }]}
      total={1}
    />,
  );

  const header = container.querySelector("th")!;
  expect(header.textContent).toBe("Name");
  expect(header.querySelector("button")).toBeNull();
  expect(header.hasAttribute("aria-sort")).toBe(false);
});
