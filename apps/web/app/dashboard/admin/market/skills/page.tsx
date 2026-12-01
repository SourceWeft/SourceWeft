import { Suspense } from "react";
import { Skeleton } from "@sourceweft/ui-web/components/ui/skeleton";

import { AdminPage } from "../../_components/admin-page";
import { SkillAllAdmin } from "../_components/skill-all-admin";

export default function AllSkillsPage() {
  return (
    <AdminPage>
      {/* `useSearchParams` needs a boundary above it. */}
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
        <SkillAllAdmin />
      </Suspense>
    </AdminPage>
  );
}
