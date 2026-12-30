import { Suspense } from "react";
import { Skeleton } from "@sourceweft/ui-web/components/ui/skeleton";

import { AdminPage } from "../../_components/admin-page";
import { SkillReportsAdmin } from "../_components/skill-reports-admin";

export default function SkillReportsPage() {
  return (
    <AdminPage>
      {/* `useSearchParams` needs a boundary above it. */}
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
        <SkillReportsAdmin />
      </Suspense>
    </AdminPage>
  );
}
