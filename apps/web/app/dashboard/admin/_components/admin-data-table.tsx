"use client";

import * as React from "react";
import {
  rowPaginationFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ChevronUp } from "lucide-react";
import { ADMIN_USER_PAGE_SIZES } from "@sourceweft/contracts";
import { Button } from "@sourceweft/ui-web/components/ui/button";
import { Skeleton } from "@sourceweft/ui-web/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@sourceweft/ui-web/components/ui/table";
import { cn } from "@sourceweft/ui-web/lib/utils";

import { OrganizationTablePagination } from "../../../_components/auth/organization/organization-table-pagination";

export type AdminColumn<Row> = {
  id: string;
  header: string;
  sortable?: boolean;
  cell: (row: Row) => React.ReactNode;
  /** For the column's header and cells. */
  className?: string;
};

const features = tableFeatures({ rowSortingFeature, rowPaginationFeature });
const SKELETON_ROWS = 5;

/**
 * An admin list as a table with a pagination footer. The server sorts and pages:
 * `rows` is the one page to show, and the caller acts on the callbacks.
 */
export function AdminDataTable<Row extends object>({
  columns,
  rows,
  getRowId,
  total,
  page,
  pageSize,
  sort,
  order,
  onSort,
  onPage,
  onPageSize,
  busy,
  empty,
  paginationLabels,
}: {
  columns: AdminColumn<Row>[];
  /** Null until the first answer. */
  rows: Row[] | null;
  getRowId: (row: Row) => string;
  total: number;
  page: number;
  pageSize: number;
  sort: string;
  order: "asc" | "desc";
  onSort: (id: string) => void;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  /** A new page is on its way; the rows shown are the previous ones. */
  busy: boolean;
  empty: string;
  paginationLabels: React.ComponentProps<
    typeof OrganizationTablePagination
  >["localization"];
}) {
  const columnDefs = React.useMemo(
    () => columns.map(({ id }) => ({ id })),
    [columns],
  );
  const data = React.useMemo(() => rows ?? [], [rows]);
  const table = useTable({
    features,
    columns: columnDefs,
    data,
    getRowId,
    manualSorting: true,
    manualPagination: true,
    rowCount: total,
    state: {
      sorting: [{ id: sort, desc: order === "desc" }],
      pagination: { pageIndex: page - 1, pageSize },
    },
  });
  const visibleRows = table.getRowModel().rows;
  const pageCount = table.getPageCount();

  return (
    <div className="space-y-4">
      <div aria-busy={busy} className="overflow-hidden rounded-xl border">
        <Table className={cn(busy && rows !== null && "opacity-60")}>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {columns.map((column) => {
                const sorted = column.id === sort;
                return (
                  <TableHead
                    aria-sort={
                      !column.sortable
                        ? undefined
                        : !sorted
                          ? "none"
                          : order === "asc"
                            ? "ascending"
                            : "descending"
                    }
                    className={column.className}
                    key={column.id}
                  >
                    {column.sortable ? (
                      <Button
                        className="h-auto p-0 font-medium hover:bg-transparent"
                        onClick={() => onSort(column.id)}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        {column.header}
                        {sorted ? (
                          <ChevronUp
                            aria-hidden
                            className={cn(
                              "size-3",
                              order === "desc" && "rotate-180",
                            )}
                          />
                        ) : null}
                      </Button>
                    ) : (
                      column.header
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows === null ? (
              Array.from({ length: SKELETON_ROWS }, (_, index) => (
                <TableRow key={index}>
                  {columns.map((column) => (
                    <TableCell
                      className={cn("py-3", column.className)}
                      key={column.id}
                    >
                      <Skeleton className="h-5 w-full min-w-16" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : visibleRows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  className="py-12 text-center text-muted-foreground"
                  colSpan={columns.length}
                >
                  {empty}
                </TableCell>
              </TableRow>
            ) : (
              visibleRows.map((row) => (
                <TableRow key={row.id}>
                  {columns.map((column) => (
                    <TableCell
                      className={cn("py-3", column.className)}
                      key={column.id}
                    >
                      {column.cell(row.original)}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <OrganizationTablePagination
        canNextPage={page < pageCount}
        canPreviousPage={page > 1}
        disabled={busy}
        localization={paginationLabels}
        onFirstPage={() => onPage(1)}
        onLastPage={() => onPage(pageCount)}
        onNextPage={() => onPage(page + 1)}
        onPageSizeChange={onPageSize}
        onPreviousPage={() => onPage(page - 1)}
        pageCount={pageCount}
        pageIndex={page - 1}
        pageSize={pageSize}
        pageSizeOptions={ADMIN_USER_PAGE_SIZES}
        rowCount={total}
        visibleRowCount={visibleRows.length}
      />
    </div>
  );
}
