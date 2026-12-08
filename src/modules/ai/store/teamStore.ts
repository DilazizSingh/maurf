import { create } from "zustand";
import type { BusChanges, BusMessage, BusSnapshot, FileClaim, SharedItem } from "../lib/native";

/** Messages and shared context of a chat's newest plan, as Rust reports them. */
export type Team = {
  run: number;
  messages: Record<number, BusMessage>;
  items: Record<string, SharedItem>;
  claims: Record<string, FileClaim>;
};

type TeamStore = {
  bySession: Record<string, Team>;
  apply: (p: BusChanges) => void;
  load: (session: string, snapshot: BusSnapshot) => void;
};

const claimKey = (c: FileClaim) => `${c.task} ${c.file}`;
const byKey = <T>(list: T[], key: (t: T) => string | number) => Object.fromEntries(list.map((t) => [key(t), t]));

export const useTeamStore = create<TeamStore>((set) => ({
  bySession: {},
  apply: ({ session, run, changes }) =>
    set((s) => {
      const old = s.bySession[session];
      if (old && old.run > run) return s;
      const same = old?.run === run ? old : undefined;
      const team: Team = { run, messages: { ...same?.messages }, items: { ...same?.items }, claims: { ...same?.claims } };
      for (const c of changes) {
        if ("message" in c) team.messages[c.message.id] = c.message;
        else if ("item" in c) team.items[c.item.id] = c.item;
        else team.claims[claimKey(c.claim)] = c.claim;
      }
      return { bySession: { ...s.bySession, [session]: team } };
    }),
  // Events come in order, so one that arrived while this was loading wins.
  load: (session, snap) =>
    set((s) => {
      const old = s.bySession[session];
      if (old && old.run > snap.run) return s;
      const same = old?.run === snap.run ? old : undefined;
      const team: Team = {
        run: snap.run,
        messages: { ...byKey(snap.messages, (m) => m.id), ...same?.messages },
        items: { ...byKey(snap.items, (i) => i.id), ...same?.items },
        claims: { ...byKey(snap.claims, claimKey), ...same?.claims },
      };
      return { bySession: { ...s.bySession, [session]: team } };
    }),
}));
