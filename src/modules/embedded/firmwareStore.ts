import { create } from "zustand";

/** "overview" is the Embedded view's first page; the others are its tabs. */
export type FirmwareTab = "overview" | "libraries" | "examples" | "new";
export type NewKind = "arduino" | "platformio";

type State = {
  tab: FirmwareTab;
  /** Which kind of project the New tab starts. */
  newKind: NewKind;
  /** A header a failed build could not find; the Libraries tab searches for it. */
  header: string | null;
  /** The PlatformIO framework the New tab starts on (ESP-IDF for app_main code). */
  framework: string | null;
  /** Bumped to ask the main window to show the view. */
  request: number;
  setTab: (tab: FirmwareTab) => void;
  setNewKind: (kind: NewKind) => void;
  clearHeader: () => void;
  show: (
    tab: FirmwareTab,
    opts?: { kind?: NewKind; header?: string; framework?: string },
  ) => void;
};

/** The docked Embedded view: overview, Libraries, Examples and New project. */
export const useFirmwareView = create<State>((set) => ({
  tab: "overview",
  newKind: "arduino",
  header: null,
  framework: null,
  request: 0,
  setTab: (tab) => set({ tab }),
  setNewKind: (newKind) => set({ newKind }),
  clearHeader: () => set({ header: null }),
  show: (tab, opts) =>
    set((s) => ({
      tab,
      newKind: opts?.kind ?? s.newKind,
      header: opts?.header ?? (tab === "libraries" ? s.header : null),
      framework: opts?.framework ?? null,
      request: s.request + 1,
    })),
}));
