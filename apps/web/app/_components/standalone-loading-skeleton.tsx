/**
 * Loading states for pages outside the dashboard. They live apart from the
 * dashboard skeletons, whose text needs translations these pages do not ship.
 */
import {
  Card,
  CardHeader,
  CardContent,
  CardFooter,
} from "@sourceweft/ui-web/components/ui/card";
import { cn } from "@sourceweft/ui-web/lib/utils";

export { AuthRouteSkeleton } from "./auth-loading-skeleton";

function SkeletonBlock({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "max-w-full animate-pulse rounded-md bg-muted/80",
        className,
      )}
    />
  );
}

function SkeletonLine({ className }: { className?: string }) {
  return <SkeletonBlock className={cn("h-3", className)} />;
}

export function SettingsStandaloneRouteSkeleton() {
  return (
    <main className="container p-4 md:p-6">
      <div className="flex w-full flex-col gap-4 md:gap-6">
        <div className="flex w-fit gap-1 rounded-lg bg-muted p-1">
          {Array.from({ length: 3 }, (_, index) => (
            <SkeletonBlock key={index} className="h-7 w-24" />
          ))}
        </div>
        <section className="flex w-full flex-col gap-6">
          <SettingsCardRouteSkeleton withAvatar />
          <SettingsCardRouteSkeleton />
          <SettingsCardRouteSkeleton />
        </section>
      </div>
    </main>
  );
}

function SettingsCardRouteSkeleton({ withAvatar }: { withAvatar?: boolean }) {
  return (
    <Card className="w-full">
      <CardHeader>
        <SkeletonLine className="h-5 w-1/3 md:h-5" />
        <SkeletonLine className="mt-1 w-2/3" />
      </CardHeader>

      <CardContent>
        {withAvatar ? (
          <div className="flex items-center gap-4">
            <SkeletonBlock className="size-16 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-3">
              <SkeletonBlock className="h-10 rounded-md" />
              <SkeletonLine className="w-48 max-w-full" />
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <SkeletonBlock className="h-10 rounded-md" />
            <SkeletonBlock className="h-10 rounded-md" />
          </div>
        )}
      </CardContent>

      <CardFooter className="flex-col justify-between gap-4 md:flex-row">
        <SkeletonLine className="my-0.5 w-56 max-w-full" />
        <SkeletonBlock className="h-8 w-20 rounded-md md:ms-auto" />
      </CardFooter>
    </Card>
  );
}
