import { Suspense } from "react";
import { Skeleton } from "@sourceweft/ui-web/components/ui/skeleton";

import { AdminPage } from "../../_components/admin-page";
import { SkillReviewQueues } from "../_components/skill-review-queues";

export default function SkillReviewPage() {
  return (
    <AdminPage>
      {/* `useSearchParams` needs a boundary above it. */}
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
        <SkillReviewQueues />
      </Suspense>
    </AdminPage>
  );
}
