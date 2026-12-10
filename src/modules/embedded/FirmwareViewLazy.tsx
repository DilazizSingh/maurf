import { type ComponentProps, lazy, Suspense } from "react";
import type { FirmwareView as FirmwareViewType } from "./FirmwareView";

const FirmwareViewInner = lazy(() =>
  import("./FirmwareView").then((m) => ({ default: m.FirmwareView })),
);

/** Loads the Libraries, Examples and New view only when it is first shown. */
export function FirmwareView(props: ComponentProps<typeof FirmwareViewType>) {
  return (
    <Suspense fallback={null}>
      <FirmwareViewInner {...props} />
    </Suspense>
  );
}
