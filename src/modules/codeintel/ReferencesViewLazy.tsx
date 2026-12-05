import { type ComponentProps, lazy, Suspense } from "react";
import type { ReferencesView as ReferencesViewType } from "./ReferencesView";

const ReferencesViewInner = lazy(() =>
  import("./ReferencesView").then((m) => ({ default: m.ReferencesView })),
);

export function ReferencesView(props: ComponentProps<typeof ReferencesViewType>) {
  return (
    <Suspense fallback={null}>
      <ReferencesViewInner {...props} />
    </Suspense>
  );
}
