"use client";

import { useTranslations } from "next-intl";
import { ADMIN_PAGE_SIZES, type AdminPageSize } from "@sourceweft/contracts";

import { OrganizationTablePagination } from "../../../_components/auth/organization/organization-table-pagination";

/** The footer of a paged admin list: the range shown, page size and page moves. */
export function AdminPagination({
  page,
  pageSize,
  total,
  visibleRowCount,
  busy,
  onPage,
  onPageSize,
}: {
  page: number;
  pageSize: number;
  total: number;
  visibleRowCount: number;
  busy: boolean;
  onPage: (page: number) => void;
  onPageSize: (size: AdminPageSize) => void;
}) {
  const t = useTranslations("dashboardAdmin.pagination");
  const pageCount = Math.ceil(total / pageSize);
  return (
    <OrganizationTablePagination
      canNextPage={page < pageCount}
      canPreviousPage={page > 1}
      disabled={busy}
      // The footer fills these placeholders itself.
      localization={{
        paginationRange: t("range", {
          from: "{{from}}",
          to: "{{to}}",
          total: "{{total}}",
        }),
        rowsPerPage: t("rowsPerPage"),
        pageOf: t("pageOf", { page: "{{page}}", pages: "{{pages}}" }),
        firstPage: t("firstPage"),
        previousPage: t("previousPage"),
        nextPage: t("nextPage"),
        lastPage: t("lastPage"),
      }}
      onFirstPage={() => onPage(1)}
      onLastPage={() => onPage(pageCount)}
      onNextPage={() => onPage(page + 1)}
      // Only the sizes offered below can be chosen.
      onPageSizeChange={(size) => onPageSize(size as AdminPageSize)}
      onPreviousPage={() => onPage(page - 1)}
      pageCount={pageCount}
      pageIndex={page - 1}
      pageSize={pageSize}
      pageSizeOptions={ADMIN_PAGE_SIZES}
      rowCount={total}
      visibleRowCount={visibleRowCount}
    />
  );
}
