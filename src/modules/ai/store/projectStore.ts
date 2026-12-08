import { create } from "zustand";
import type {
  ProjectInstructions,
  SharedConversation,
  TeamModelsView,
} from "../lib/native";

export type ProjectTab = "memory" | "instructions" | "models" | "chats";

/** An imported conversation, open read-only. */
export type Viewing = {
  shared: SharedConversation;
  turns: { role: "user" | "assistant"; text: string }[];
  file: string;
};

/** What the open project shares about AI (team.rs, share.rs), for the Project view. */
type ProjectStore = {
  root: string | null;
  instructions: ProjectInstructions | null;
  models: TeamModelsView | null;
  error: string | null;
  tab: ProjectTab;
  /** An export being previewed, and the items the user left out. */
  draft: SharedConversation | null;
  drop: number[];
  viewing: Viewing | null;
  /** Banners the user closed: `<root> <provider>`. */
  dismissed: string[];
  set: (patch: Partial<Omit<ProjectStore, "set">>) => void;
};

export const useProjectStore = create<ProjectStore>((set) => ({
  root: null,
  instructions: null,
  models: null,
  error: null,
  tab: "memory",
  draft: null,
  drop: [],
  viewing: null,
  dismissed: [],
  set: (patch) => set(patch),
}));
