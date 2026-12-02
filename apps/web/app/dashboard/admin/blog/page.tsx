import { Suspense } from "react";
import { Skeleton } from "@sourceweft/ui-web/components/ui/skeleton";

import { AdminPage } from "../_components/admin-page";
import { BlogAdmin } from "./_components/blog-admin";

export default function BlogAdminPage() {
  return (
    <AdminPage>
      {/* `useSearchParams` needs a boundary above it. */}
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
        <BlogAdmin />
      </Suspense>
    </AdminPage>
  );
}
