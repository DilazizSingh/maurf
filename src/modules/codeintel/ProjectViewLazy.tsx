import { type ComponentProps, lazy, Suspense } from "react";
import type { ProjectView as ProjectViewType } from "./ProjectView";

const ProjectViewInner = lazy(() =>
  import("./ProjectView").then((m) => ({ default: m.ProjectView })),
);

export function ProjectView(props: ComponentProps<typeof ProjectViewType>) {
  return (
    <Suspense fallback={null}>
      <ProjectViewInner {...props} />
    </Suspense>
  );
}
