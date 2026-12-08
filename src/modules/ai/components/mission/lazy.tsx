import { lazy, Suspense } from "react";

const Inner = lazy(() =>
  import("./MissionControl").then((m) => ({ default: m.MissionControl })),
);

export function MissionControl() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
