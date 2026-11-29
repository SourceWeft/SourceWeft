import { Suspense } from "react";
import { Skeleton } from "@sourceweft/ui-web/components/ui/skeleton";

import { AdminPage } from "../_components/admin-page";
import { UsersAdmin } from "./_components/users-admin";

export default function AdminUsersPage() {
  return (
    <AdminPage>
      {/* `useSearchParams` needs a boundary above it. */}
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
        <UsersAdmin />
      </Suspense>
    </AdminPage>
  );
}
