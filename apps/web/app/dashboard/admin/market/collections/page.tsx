import { Suspense } from "react";
import { Skeleton } from "@sourceweft/ui-web/components/ui/skeleton";

import { AdminPage } from "../../_components/admin-page";
import { SkillCollectionsAdmin } from "../_components/skill-collections-admin";

export default function SkillCollectionsPage() {
  return (
    <AdminPage>
      {/* `useSearchParams` needs a boundary above it. */}
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
        <SkillCollectionsAdmin />
      </Suspense>
    </AdminPage>
  );
}
