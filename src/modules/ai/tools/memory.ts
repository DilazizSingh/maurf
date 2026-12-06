import { tool } from "ai";
import { z } from "zod";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { MEMORY_KINDS, type MemoryChange, memory, settled } from "../lib/memory";
import { useChatStore } from "../store/chatStore";

const kind = z
  .enum(MEMORY_KINDS)
  .describe(
    "convention: how code is written here; decision: an architecture choice and its reason; build: how to build, run or test; pitfall: something that goes wrong; preference: how the user wants you to work in this project; note: anything else.",
  );
const title = z.string().min(1).max(120).describe("Short and specific: what it is about.");
const text = z
  .string()
  .min(1)
  .max(2000)
  .describe("The fact itself, in one to four sentences that make sense without this chat.");
const why = z.string().max(240).describe("Why it is worth keeping, e.g. what the user said or what went wrong.");

const NO_PROJECT = { error: "no project is open" };

/** Saves at once when the user turned auto-save on; otherwise they get a card to approve. */
async function propose(
  root: string,
  change: MemoryChange,
  shown: { title: string; text?: string; kind?: (typeof MEMORY_KINDS)[number] },
) {
  const auto = usePreferencesStore.getState().memoryAutoSave;
  const entry = auto
    ? await memory.change(root, change, "agent")
    : await memory.check(root, change);
  const { title, text, kind } = entry ?? shown;
  return settled({ status: auto ? "saved" : "suggested", root, change, title, text, kind });
}

const attempt = async <T>(work: () => Promise<T>) => {
  try {
    return await work();
  } catch (e) {
    return { error: String(e instanceof Error ? e.message : e) };
  }
};

export function buildMemoryTools() {
  // The open project, also for a subtask that works in its own copy of it.
  const project = () => useChatStore.getState().live.getWorkspaceRoot();
  return {
    memory_read: tool({
      description:
        "Read the project memory: conventions, decisions, build and test notes, pitfalls and preferences saved for this project in earlier chats. Entries relevant to the prompt are already in <project_context>; use this for the others, or to find an entry's id.",
      inputSchema: z.object({
        query: z.string().max(200).optional().describe("Words to look for. Omit to list everything."),
      }),
      execute: ({ query }) =>
        attempt(async () => {
          const root = project();
          if (!root) return NO_PROJECT;
          const { entries, total } = await memory.list(root, query);
          const active = entries.filter((e) => !e.disabled).slice(0, 30);
          return {
            total,
            entries: active.map(({ id, kind, title, text, added, updated, stale }) => ({
              id,
              kind,
              title,
              text,
              date: updated || added,
              ...(stale ? { possibly_stale: stale } : {}),
            })),
          };
        }),
    }),
    memory_add: tool({
      description:
        "Save one durable fact about this project for future chats. Only what the code and MAURF.md do not already say. Never secrets, and nothing that matters only to this task. The user approves it in a card unless auto-save is on; the run goes on meanwhile.",
      inputSchema: z.object({ kind, title, text, why }),
      execute: (entry) =>
        attempt(async () => {
          const root = project();
          return root ? propose(root, { op: "add", ...entry }, entry) : NO_PROJECT;
        }),
    }),
    memory_update: tool({
      description: "Correct an entry of the project memory. Give only the fields that change.",
      inputSchema: z.object({
        id: z.string().describe("The entry's id, from <project_context> or memory_read."),
        kind: kind.optional(),
        title: title.optional(),
        text: text.optional(),
        why: why.optional(),
      }),
      execute: (entry) =>
        attempt(async () => {
          const root = project();
          return root
            ? propose(root, { op: "update", ...entry }, { title: entry.title ?? entry.id })
            : NO_PROJECT;
        }),
    }),
    memory_delete: tool({
      description: "Delete an entry of the project memory that is wrong or no longer true.",
      inputSchema: z.object({ id: z.string().describe("The entry's id.") }),
      execute: ({ id }) =>
        attempt(async () => {
          const root = project();
          if (!root) return NO_PROJECT;
          const entry = (await memory.list(root)).entries.find((e) => e.id === id);
          return propose(
            root,
            { op: "delete", ids: [id] },
            { title: entry?.title ?? id, text: entry?.text, kind: entry?.kind },
          );
        }),
    }),
  };
}
