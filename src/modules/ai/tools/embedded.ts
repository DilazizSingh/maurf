import {
  BUILD_TASK,
  embedded,
  embeddedAgent,
  LIB_TASK,
} from "@/modules/embedded/native";
import { useEmbeddedStore } from "@/modules/embedded/store";
import { tool } from "ai";
import { z } from "zod";
import { native } from "../lib/native";
import { approvalHook, firmwareTask } from "./approval";
import type { ToolContext } from "./context";

/** A firmware project is open: its tools are offered and its secrets hidden from the model. */
export const firmwareOpen = (): boolean =>
  useEmbeddedStore.getState().project !== null;

/** A firmware file as the model may see it: its secrets as `<REDACTED#n>`. */
export async function modelView(path: string, text: string): Promise<string> {
  if (!firmwareOpen()) return text;
  return (await embeddedAgent.secretView(path, text)) ?? text;
}

/**
 * The model's new content for `path` with the secrets it never saw put back.
 * Throws when a marker cannot be placed, so a password is never overwritten.
 */
export async function secretsBack(
  path: string,
  edited: string,
  original?: string,
): Promise<string> {
  if (!firmwareOpen() || !edited.includes("<REDACTED")) return edited;
  const base =
    original ??
    (await native
      .readFile(path)
      .then((r) => (r.kind === "text" ? r.content : ""))
      .catch(() => ""));
  return embeddedAgent.secretRestore(path, base, edited);
}

const norm = (p: string) =>
  p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

const failed = (e: unknown) => ({ error: String(e) });

/**
 * Compile, upload, serial and library tools for the open firmware project.
 * None while no firmware project is open, or for an agent working in a copy
 * of the project: they act on the open project itself.
 */
export function buildEmbeddedTools(ctx: ToolContext) {
  const project = useEmbeddedStore.getState().project;
  const root = ctx.getWorkspaceRoot();
  if (!project || !root || norm(root) !== norm(project.root)) return {};
  const task = () => firmwareTask(ctx.getSessionId());
  /** Stops `cancel` when the chat is stopped while it runs. */
  const stoppable = async <T>(
    signal: AbortSignal | undefined,
    cancel: () => void,
    run: () => Promise<T>,
  ) => {
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await run();
    } catch (e) {
      return failed(e);
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  };
  const stopBuild = () => void embedded.cancel(BUILD_TASK);

  const tools = {
    list_boards_and_ports: tool({
      description:
        "List the open firmware project's selected board (FQBN or PlatformIO environment), the selected port, every connected serial port with the boards detected on it, and the Serial Monitor's state. Only the user changes the board or port, in the editor toolbar.",
      inputSchema: z.object({}),
      execute: async () => embeddedAgent.boards().catch(failed),
    }),

    compile: tool({
      description:
        "Build the open firmware project for the selected board (the toolbar's Verify). Returns ok, structured errors (file, line, message), flash and RAM use against the board's limits, headers no installed library provides, and next_step. Follow next_step: after the same error three times it says STOP; then stop and ask the user.",
      inputSchema: z.object({}),
      execute: async (_input, { abortSignal }) =>
        stoppable(abortSignal, stopBuild, () => embeddedAgent.compile(task())),
    }),

    upload: tool({
      description:
        "Build and upload the firmware to the selected board on the selected port (the toolbar's Upload). The user approves each upload on a card that shows the board, the port and what happens. It replaces the program on the board; it never erases the whole chip, writes fuses or burns a bootloader. After a good upload, call read_serial to check the board does what was asked.",
      inputSchema: z.object({}),
      needsApproval: approvalHook(ctx, "upload"),
      execute: async (_input, { toolCallId, abortSignal }) =>
        stoppable(abortSignal, stopBuild, () =>
          embeddedAgent.upload(toolCallId, task()),
        ),
    }),

    read_serial: tool({
      description:
        "Read the board's serial output through the Serial Monitor (opened with the project's baud rate when closed). Without wait_for: the last `lines` lines, after listening timeout_secs seconds if given. With wait_for: waits up to timeout_secs (default 10, max 120) for a line containing that text (any case) or matching /regex/; what the board printed since your last upload counts unless only_new. Returns the lines, any decoded crash, and next_step. Secrets are masked.",
      inputSchema: z.object({
        lines: z
          .number()
          .int()
          .min(1)
          .max(400)
          .optional()
          .describe("How many of the newest lines to return. Default 40."),
        wait_for: z
          .string()
          .max(300)
          .optional()
          .describe("Text to wait for, or /regex/."),
        timeout_secs: z.number().int().min(0).max(120).optional(),
        only_new: z
          .boolean()
          .optional()
          .describe("Only lines that arrive after this call starts."),
      }),
      execute: async (
        { lines, wait_for, timeout_secs, only_new },
        { toolCallId, abortSignal },
      ) =>
        stoppable(
          abortSignal,
          () => void embeddedAgent.cancelRead(toolCallId),
          () =>
            embeddedAgent.readSerial(toolCallId, task(), {
              lines,
              waitFor: wait_for,
              timeoutSecs: timeout_secs,
              onlyNew: only_new,
            }),
        ),
    }),

    write_serial: tool({
      description:
        "Send one line of text to the board over the serial port (what typing in the Serial Monitor does). The user approves it first. line_ending: none, lf, cr or crlf (default: the monitor's setting). Then call read_serial with only_new to see the reply.",
      inputSchema: z.object({
        text: z.string().max(1024),
        line_ending: z.enum(["none", "lf", "cr", "crlf"]).optional(),
      }),
      needsApproval: approvalHook(ctx, "write_serial"),
      execute: async ({ text, line_ending }, { toolCallId }) =>
        embeddedAgent
          .writeSerial(toolCallId, task(), text, line_ending ?? null)
          .catch(failed),
    }),
  };
  if (project.kind === "rust") return tools;

  return {
    ...tools,
    search_library: tool({
      description:
        "Search the Arduino library index, or the PlatformIO registry in a PlatformIO project. Set header to find the library that provides a missing header (e.g. Adafruit_GFX.h). Returns names, PlatformIO owners, latest and installed versions.",
      inputSchema: z.object({
        query: z.string().min(1).max(200),
        header: z.boolean().optional(),
      }),
      execute: async ({ query, header }) => {
        try {
          const found = await embedded.searchLibraries(query, header ?? false);
          return {
            libraries: found.slice(0, 15).map((l) => ({
              name: l.name,
              owner: l.owner,
              latest: l.latest,
              installed: l.installed,
              about: l.sentence.slice(0, 160),
            })),
            more: Math.max(0, found.length - 15),
          };
        } catch (e) {
          return failed(e);
        }
      },
    }),

    install_library: tool({
      description:
        "Install a library for this project: into the sketchbook for an Arduino sketch, or into platformio.ini lib_deps for a PlatformIO project. The user approves it first. Use the exact name from search_library, and its owner in a PlatformIO project. Compile again afterwards.",
      inputSchema: z.object({
        name: z.string().min(1).max(200),
        version: z.string().max(40).optional(),
        owner: z.string().max(100).optional(),
      }),
      needsApproval: approvalHook(ctx, "install_library"),
      execute: async ({ name, version, owner }, { toolCallId, abortSignal }) =>
        stoppable(
          abortSignal,
          () => void embedded.cancel(LIB_TASK),
          () =>
            embeddedAgent.installLibrary(
              toolCallId,
              task(),
              name,
              version ?? null,
              owner ?? null,
            ),
        ),
    }),
  };
}
