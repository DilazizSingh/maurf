import { lazy, Suspense } from "react";

const Inner = lazy(() =>
  import("./ComparePane").then((m) => ({ default: m.ComparePane })),
);

export function ComparePane() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
