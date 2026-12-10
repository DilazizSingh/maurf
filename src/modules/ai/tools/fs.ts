import { tool } from "ai";
import { z } from "zod";
import { codeIntel } from "@/modules/codeintel/lib/native";
import { native } from "../lib/native";
import {
  checkReadableCanonical,
  checkWritableCanonical,
} from "../lib/security";
import { newQueuedEditId, usePlanStore } from "../store/planStore";
import { isOutsideProject, resolvePath, type ToolContext } from "./context";
import { approvalHook } from "./approval";
import { checkpointBeforeWrite, otherTaskChanged } from "../lib/taskRuntime";
import { modelView, secretsBack } from "./embedded";

const READ_BYTE_CAP = 25 * 1024;
const READ_LINE_CAP = 2000;
const UNSAVED_NOTE =
  "The user has unsaved edits to this file open in the editor (diff: disk -> screen). `content` is the file on disk, which edits apply to.";

/** What the user sees but has not saved, so answers match the screen. */
async function onScreen(abs: string) {
  const diff = await codeIntel.bufferDiff(abs).catch(() => null);
  return diff ? { unsaved_editor_changes: diff, unsaved_note: UNSAVED_NOTE } : {};
}

/**
 * Overwriting a file whose content this agent has not seen would drop someone
 * else's change: a file changed since its last read, or one another agent
 * task changed that it never read. Checked after any wait for that task.
 */
async function staleOverwrite(abs: string, ctx: ToolContext): Promise<string | null> {
  const seen = ctx.readCache.get(abs);
  const other = otherTaskChanged(ctx.getSessionId(), abs);
  if (!seen && !other) return null;
  let r: Awaited<ReturnType<typeof native.readFile>>;
  try {
    r = await native.readFile(abs);
  } catch {
    return null; // gone or new: nothing to overwrite
  }
  if (r.kind !== "text") return null;
  if (seen && seen.size === r.content.length && seen.hash === djb2(r.content)) return null;
  const who = other ? " Another agent task changed it." : "";
  return `${abs} changed since you last read it.${who} Not overwritten: read it again and fold your change into the current content (prefer edit).`;
}

function djb2(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return h >>> 0;
}

export function buildFsTools(ctx: ToolContext) {
  return {
    read_file: tool({
      description:
        "Read a UTF-8 text file. Defaults to the first 2000 lines (capped at 25KB). Pass `offset`/`limit` for line-based windowing of large files. Refuses binary, oversized, or sensitive files (.env, keys, credentials). If you call this on the same path twice in a session without edits in between, the second call returns `unchanged: true` instead of re-emitting the content — re-read the prior tool result.",
      inputSchema: z.object({
        path: z
          .string()
          .describe("Absolute path, or relative to the active terminal cwd."),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("0-based start line. Default 0."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(10000)
          .optional()
          .describe("Max lines to return. Default 2000."),
      }),
      needsApproval: ({ path }) => isOutsideProject(ctx, path),
      execute: async ({ path, offset, limit }) => {
        const reqPath = resolvePath(path, ctx.getCwd());
        const safety = await checkReadableCanonical(reqPath, native.canonicalize);
        if (!safety.ok) return { error: safety.reason, path: reqPath };
        const abs = safety.canonical;
        try {
          const r = await native.readFile(abs);
          if (r.kind === "binary")
            return { error: "binary file refused", path: abs, size: r.size };
          if (r.kind === "toolarge")
            return {
              error: `file too large (${r.size} bytes, limit ${r.limit})`,
              path: abs,
            };

          const hash = djb2(r.content);
          const isFullRead = offset === undefined && limit === undefined;
          const prior = ctx.readCache.get(abs);
          const unsaved = await onScreen(abs);
          if (isFullRead && prior && prior.size === r.size && prior.hash === hash) {
            return { path: abs, unchanged: true, size: r.size, ...unsaved };
          }
          ctx.readCache.set(abs, { size: r.size, hash });
          // A firmware project's WiFi passwords and tokens show as <REDACTED#n>.
          const text = await modelView(abs, r.content);

          if (isFullRead) {
            const lines = text.split("\n");
            const sliceEnd = Math.min(lines.length, READ_LINE_CAP);
            let content = lines.slice(0, sliceEnd).join("\n");
            let truncated = sliceEnd < lines.length;
            if (content.length > READ_BYTE_CAP) {
              content = content.slice(0, READ_BYTE_CAP);
              truncated = true;
            }
            return {
              path: abs,
              content,
              size: r.size,
              total_lines: lines.length,
              ...(truncated
                ? { truncated: true, hint: "call read_file with offset to continue" }
                : {}),
              ...unsaved,
            };
          }

          const lines = text.split("\n");
          const start = offset ?? 0;
          const requested = limit ?? READ_LINE_CAP;
          const end = Math.min(lines.length, start + requested);
          let content = lines.slice(start, end).join("\n");
          let truncated = end < lines.length;
          if (content.length > READ_BYTE_CAP) {
            content = content.slice(0, READ_BYTE_CAP);
            truncated = true;
          }
          return {
            path: abs,
            content,
            size: r.size,
            total_lines: lines.length,
            start_line: start,
            end_line: end,
            ...(truncated ? { truncated: true } : {}),
            ...unsaved,
          };
        } catch (e) {
          return { error: String(e), path: abs };
        }
      },
    }),

    list_directory: tool({
      description:
        "List immediate entries (files + directories) in a directory. Hidden entries are omitted.",
      inputSchema: z.object({
        path: z
          .string()
          .describe("Absolute path, or relative to the active terminal cwd."),
      }),
      needsApproval: ({ path }) => isOutsideProject(ctx, path),
      execute: async ({ path }) => {
        const reqPath = resolvePath(path, ctx.getCwd());
        const safety = await checkReadableCanonical(reqPath, native.canonicalize);
        if (!safety.ok) return { error: safety.reason, path: reqPath };
        const abs = safety.canonical;
        try {
          const entries = await native.readDir(abs);
          return {
            path: abs,
            entries: entries.map((e) => ({ name: e.name, kind: e.kind })),
          };
        } catch (e) {
          return { error: String(e), path: abs };
        }
      },
    }),

    write_file: tool({
      description:
        "Create or overwrite a file with the given content. Always asks the user before running. Prefer `edit` / `multi_edit` for in-place changes — only use `write_file` for creating a brand-new file or fully replacing a tiny one.",
      inputSchema: z.object({
        path: z.string(),
        content: z.string(),
      }),
      needsApproval: approvalHook(ctx, "write_file"),
      execute: async ({ path, content: written }) => {
        const reqPath = resolvePath(path, ctx.getCwd());
        const safety = await checkWritableCanonical(reqPath, native.canonicalize);
        if (!safety.ok) return { error: safety.reason, path: reqPath };
        const abs = safety.canonical;
        let content: string;
        try {
          content = await secretsBack(abs, written);
        } catch (e) {
          return { error: String(e), path: abs };
        }

        if (usePlanStore.getState().active) {
          let original = "";
          let isNewFile = false;
          try {
            const r = await native.readFile(abs);
            if (r.kind !== "text")
              return {
                error:
                  "Cannot snapshot a binary or oversized file for plan review",
                path: abs,
              };
            original = r.content;
          } catch (error) {
            if (error !== "AI file not found")
              return { error: String(error), path: abs };
            isNewFile = true;
          }
          usePlanStore.getState().enqueue({
            id: newQueuedEditId(),
            kind: "write_file",
            path: abs,
            originalContent: original,
            proposedContent: content,
            isNewFile,
          });
          return {
            path: abs,
            queued_for_plan_review: true,
            ok: true,
          };
        }

        try {
          await checkpointBeforeWrite(ctx.getSessionId(), [abs]);
          const stale = await staleOverwrite(abs, ctx);
          if (stale) return { error: stale, path: abs };
          await native.writeFile(abs, content);
          ctx.readCache.set(abs, { size: content.length, hash: djb2(content) });
          return { path: abs, bytesWritten: content.length, ok: true };
        } catch (e) {
          return { error: String(e), path: abs };
        }
      },
    }),

    create_directory: tool({
      description:
        "Create a directory (and any missing parents). Always asks the user before running.",
      inputSchema: z.object({
        path: z.string(),
      }),
      needsApproval: approvalHook(ctx, "create_directory"),
      execute: async ({ path }) => {
        const reqPath = resolvePath(path, ctx.getCwd());
        const safety = await checkWritableCanonical(reqPath, native.canonicalize);
        if (!safety.ok) return { error: safety.reason, path: reqPath };
        const abs = safety.canonical;
        if (usePlanStore.getState().active) {
          usePlanStore.getState().enqueue({
            id: newQueuedEditId(),
            kind: "create_directory",
            path: abs,
            originalContent: "",
            proposedContent: "",
            isNewFile: true,
            description: "Create directory",
          });
          return { path: abs, queued_for_plan_review: true, ok: true };
        }
        try {
          await native.createDir(abs);
          return { path: abs, ok: true };
        } catch (e) {
          return { error: String(e), path: abs };
        }
      },
    }),
  } as const;
}
