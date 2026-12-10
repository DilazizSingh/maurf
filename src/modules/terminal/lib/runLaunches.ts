/**
 * Run File: the run (an id from Rust `run_prepare`) a leaf's next PTY starts
 * instead of a shell. Taken once, when the PTY opens.
 */
const launches = new Map<number, number>();

export function setRunLaunch(leafId: number, runId: number): void {
  launches.set(leafId, runId);
}

export function takeRunLaunch(leafId: number): number | undefined {
  const id = launches.get(leafId);
  launches.delete(leafId);
  return id;
}
