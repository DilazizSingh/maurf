import { useEffect, useRef, useState } from "react";
import type { StoreApi } from "zustand";

/** Calls `flush` once, `ms` after the first of any number of changes. */
export function batched(
  subscribe: (change: () => void) => () => void,
  flush: () => void,
  ms: number,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const unsub = subscribe(() => {
    timer ??= setTimeout(() => {
      timer = null;
      flush();
    }, ms);
  });
  return () => {
    unsub();
    if (timer) clearTimeout(timer);
  };
}

/**
 * A store's value at most every `ms`, instead of on every change: ten agents
 * streaming send many events a second, and the view only needs a few frames.
 */
export function useBatched<S, T>(
  store: Pick<StoreApi<S>, "getState" | "subscribe">,
  select: (s: S) => T,
  ms = 120,
): T {
  const pick = useRef(select);
  pick.current = select;
  const [value, setValue] = useState(() => select(store.getState()));
  useEffect(() => {
    const flush = () => {
      const next = pick.current(store.getState());
      setValue(() => next);
    };
    flush();
    return batched(store.subscribe, flush, ms);
  }, [store, ms]);
  return value;
}
