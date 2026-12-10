import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useWhisperRecording } from "../hooks/useWhisperRecording";
import { expandSnippetTokens, type Snippet } from "../lib/snippets";
import { tryRunSlashCommand, type SlashCommandMeta } from "./slashCommands";
import { type SelectionSource, useChatStore } from "../store/chatStore";

const SELECTION_NAME: Record<SelectionSource, string> = {
  editor: "Editor selection",
  terminal: "Terminal selection",
  serial: "Serial Monitor",
};
import { useSnippetsStore } from "../store/snippetsStore";
import { codeIntel, type SymbolHit } from "@/modules/codeintel/lib/native";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { checkReadable } from "./security";
import { refreshSent, snapshot, track } from "./contextFreshness";
import { useCompareStore } from "../store/compareStore";

export type FileAttachment = {
  id: string;
  name: string;
  kind: "image" | "text" | "selection";
  mediaType: string;
  url?: string;
  text?: string;
  size: number;
  /** For kind === "selection": which surface it came from. */
  source?: SelectionSource;
  /** Attached by path: where the text came from, and its content hash then. */
  path?: string;
  hash?: string;
  /** One symbol of the file at `path`: its id in the index and its lines. */
  symbol?: string;
  lines?: string;
};

type MessagePart =
  | { type: "text"; text: string }
  | { type: "file"; mediaType: string; url: string; filename?: string };

const MAX_TEXT_INLINE = 200_000;
export const ACCEPTED_FILES =
  "image/*,.txt,.md,.json,.yaml,.yml,.toml,.sh,.zsh,.bash,.py,.js,.jsx,.ts,.tsx,.rs,.go,.java,.c,.cpp,.h,.hpp,.html,.css,.csv,.log,.config,.conf,.ini,Dockerfile,.dockerfile";

function fileBlock(f: FileAttachment): string {
  const base = f.path?.split("/").pop();
  const name = f.symbol ? `${base}#${f.name}` : f.name;
  const at = f.path ? ` path="${f.path}"` : "";
  const lines = f.symbol ? ` lines="${f.lines}" symbol="${f.name}"` : "";
  return `<file name="${name}"${at}${lines} mediaType="${f.mediaType}">\n${f.text ?? ""}\n</file>`;
}

const selectionBlock = (f: FileAttachment) =>
  `<selection source="${f.source ?? "terminal"}">\n${f.text ?? ""}\n</selection>`;

/** The prompt as it would be sent now, for previewing the code that goes with it. */
export function draftPrompt(value: string, files: FileAttachment[]): string {
  const blocks = files.flatMap((f) =>
    f.kind === "text" ? [fileBlock(f)] : f.kind === "selection" ? [selectionBlock(f)] : [],
  );
  return [...blocks, value.trim()].join("\n\n").trim();
}

function refuseSecret(name: string) {
  toast.error(`${name} was not attached`, {
    description: "It looks like a file that holds secrets, and those are never sent to a model.",
  });
}

type Voice = ReturnType<typeof useWhisperRecording>;

type ComposerCtx = {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
  setValue: React.Dispatch<React.SetStateAction<string>>;
  files: FileAttachment[];
  addFiles: (list: FileList | null) => Promise<void>;
  /** Attach a file by absolute path — used by the file explorer's "Attach to Agent". */
  attachFileByPath: (path: string) => Promise<void>;
  attachSymbol: (root: string, symbol: SymbolHit) => Promise<void>;
  removeFile: (id: string) => void;
  pickedSnippets: Snippet[];
  addSnippet: (s: Snippet) => void;
  removeSnippet: (id: string) => void;
  pickedCommands: SlashCommandMeta[];
  addCommand: (c: SlashCommandMeta) => void;
  removeCommand: (name: string) => void;
  isBusy: boolean;
  submit: () => void;
  /** Moves the draft to the Compare tab, where several models answer it. */
  compare: () => void;
  stop: () => void;
  voice: Voice;
  canSend: boolean;
};

const Ctx = createContext<ComposerCtx | null>(null);

export function useComposer(): ComposerCtx {
  const ctx = useContext(Ctx);
  if (!ctx)
    throw new Error("useComposer must be used inside <AiComposerProvider>");
  return ctx;
}

type ProviderProps = {
  children: React.ReactNode;
};

export function AiComposerProvider({ children }: ProviderProps) {
  const sessionId = useChatStore((s) => s.activeSessionId);
  const status = useChatStore((s) => s.agentMeta.status);
  const isBusy = status === "thinking" || status === "streaming";

  const [value, setValue] = useState("");
  const [files, setFiles] = useState<FileAttachment[]>([]);
  const [pickedSnippets, setPickedSnippets] = useState<Snippet[]>([]);
  const [pickedCommands, setPickedCommands] = useState<SlashCommandMeta[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const focusSignal = useChatStore((s) => s.focusSignal);
  const pendingPrefill = useChatStore((s) => s.pendingPrefill);
  const consumePrefill = useChatStore((s) => s.consumePrefill);
  const pendingSelections = useChatStore((s) => s.pendingSelections);
  const consumeSelections = useChatStore((s) => s.consumeSelections);

  useEffect(() => {
    if (focusSignal === 0) return;
    textareaRef.current?.focus();
    if (pendingPrefill != null) {
      const text = consumePrefill();
      if (text) setValue((v) => (v ? `${text}${v}` : text));
    }
  }, [focusSignal, pendingPrefill, consumePrefill]);

  // Re-focus the textarea whenever the agent finishes a response
  const prevIsBusyRef = useRef(false);
  useEffect(() => {
    if (prevIsBusyRef.current && !isBusy) {
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
    prevIsBusyRef.current = isBusy;
  }, [isBusy, textareaRef]);

  // Listen for explorer's "Attach to Agent" event.
  useEffect(() => {
    const onAttach = (e: Event) => {
      const path = (e as CustomEvent<string>).detail;
      if (typeof path === "string" && path.length > 0) {
        void attachFileByPath(path);
      }
    };
    window.addEventListener("maurf:ai-attach-file", onAttach);
    return () => window.removeEventListener("maurf:ai-attach-file", onAttach);
    // attachFileByPath is stable for our purposes (closes over setFiles only)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (pendingSelections.length === 0) return;
    const drained = consumeSelections();
    if (drained.length === 0) return;
    setFiles((prev) => {
      const existing = new Set(prev.map((f) => f.id));
      const next: FileAttachment[] = [];
      for (const sel of drained) {
        if (existing.has(sel.id)) continue;
        next.push({
          id: sel.id,
          name: SELECTION_NAME[sel.source],
          kind: "selection",
          mediaType: "text/plain",
          text: sel.text,
          size: sel.text.length,
          source: sel.source,
        });
      }
      return next.length ? [...prev, ...next] : prev;
    });
  }, [pendingSelections, consumeSelections]);

  const voice = useWhisperRecording({
    onResult: (transcript: string) => {
      setValue((v) => (v ? `${v} ${transcript}` : transcript));
      requestAnimationFrame(() => textareaRef.current?.focus());
    },
  });

  const addFiles = async (list: FileList | null) => {
    if (!list) return;
    const next: FileAttachment[] = [];
    for (const f of Array.from(list)) {
      if (!f.type.startsWith("image/") && !checkReadable(f.name).ok) {
        refuseSecret(f.name);
        continue;
      }
      const att = await readAttachment(f);
      if (att) next.push(att);
    }
    if (next.length) setFiles((prev) => [...prev, ...next]);
  };

  const removeFile = (id: string) =>
    setFiles((prev) => prev.filter((f) => f.id !== id));

  const addSnippet = (s: Snippet) =>
    setPickedSnippets((prev) =>
      prev.some((p) => p.id === s.id) ? prev : [...prev, s],
    );
  const removeSnippet = (id: string) =>
    setPickedSnippets((prev) => prev.filter((s) => s.id !== id));

  const addCommand = (cmd: SlashCommandMeta) =>
    setPickedCommands((prev) =>
      prev.some((p) => p.name === cmd.name) ? prev : [...prev, cmd],
    );
  const removeCommand = (name: string) =>
    setPickedCommands((prev) => prev.filter((c) => c.name !== name));

  const attachFileByPath = async (path: string) => {
    if (!checkReadable(path).ok) {
      refuseSecret(path.split("/").pop() || path);
      return;
    }
    // What is on screen (an unsaved buffer) when there is one, hashed so a
    // later change is flagged and re-sent. Files outside the workspace keep the
    // plain read below, untracked.
    const snap = [...(await snapshot([path])).values()][0];
    if (snap?.hash && snap.text !== null) {
      const id = `path-${path}`;
      const att: FileAttachment = {
        id,
        name: path.split("/").pop() || path,
        kind: "text",
        mediaType: "text/plain",
        text: snap.text,
        size: snap.text.length,
        path,
        hash: snap.hash,
      };
      track([path]);
      setFiles((prev) => (prev.some((f) => f.id === id) ? prev : [...prev, att]));
      useChatStore.getState().focusInput();
      return;
    }
    try {
      type ReadResult =
        | { kind: "text"; content: string; size: number }
        | { kind: "binary"; size: number }
        | { kind: "toolarge"; size: number; limit: number };
      const result = await invoke<ReadResult>("fs_read_file", {
        path,
        workspace: currentWorkspaceEnv(),
      });
      if (result.kind !== "text") {
        // Binary/oversize files: skip (could surface a toast in future).
        console.warn("attachFileByPath: skipped non-text file", path, result);
        return;
      }
      const name = path.split("/").pop() || path;
      const id = `path-${path}`;
      const text = await codeIntel.redact(result.content);
      setFiles((prev) => {
        if (prev.some((f) => f.id === id)) return prev;
        const att: FileAttachment = {
          id,
          name,
          kind: "text",
          mediaType: "text/plain",
          text,
          size: result.size,
        };
        return [...prev, att];
      });
      // Open the AI panel & focus the input so the user sees the chip.
      useChatStore.getState().focusInput();
    } catch (e) {
      console.error("attachFileByPath failed:", e);
    }
  };

  const attachSymbol = async (root: string, symbol: SymbolHit) => {
    try {
      const code = await codeIntel.readSymbol(root, symbol.id);
      const id = `symbol-${symbol.id}`;
      const att: FileAttachment = {
        id,
        name: symbol.name,
        kind: "text",
        mediaType: "text/plain",
        text: code.text,
        size: code.text.length,
        path: code.path,
        symbol: symbol.id,
        lines: `${code.start}-${code.end}`,
      };
      setFiles((prev) => (prev.some((f) => f.id === id) ? prev : [...prev, att]));
    } catch (e) {
      toast.error(`${symbol.name} could not be attached`, { description: String(e) });
    }
  };

  /** The draft as it would go out now. Attachments of earlier prompts that
   *  changed since go out again with `resend`. */
  const gather = async (text: string, resend: string | null) => {
    const textFiles = files.filter((f) => f.kind === "text");
    const selections = files.filter((f) => f.kind === "selection");
    const root = useChatStore.getState().live.getWorkspaceRoot();
    const { body, blocks: snippetBlocks } = expandSnippetTokens(
      text,
      useSnippetsStore.getState().snippets,
    );
    const seenHandles = new Set<string>();
    const allSnippetBlocks: string[] = [];
    for (const s of pickedSnippets) {
      if (seenHandles.has(s.handle)) continue;
      seenHandles.add(s.handle);
      allSnippetBlocks.push(
        `<snippet name="${s.handle}">\n${s.content}\n</snippet>`,
      );
    }
    for (const block of snippetBlocks) {
      const m = block.match(/^<snippet name="([^"]+)"/);
      if (m && seenHandles.has(m[1])) continue;
      if (m) seenHandles.add(m[1]);
      allSnippetBlocks.push(block);
    }
    const tracked = textFiles.filter((f) => f.path && f.hash);
    const now = await snapshot(tracked.map((f) => f.path as string));
    const current = [...now.values()];
    const sentNow = tracked.map((f) => {
      const snap = current.find((s) => s.path === f.path);
      return snap?.hash && snap.text !== null
        ? { ...f, text: snap.text, hash: snap.hash }
        : f;
    });
    const refreshed = resend
      ? await refreshSent(
          resend,
          sentNow.map((f) => ({
            path: f.path as string,
            name: f.name,
            hash: f.hash as string,
          })),
        )
      : [];
    const fresh = new Map(sentNow.map((f) => [f.id, f]));
    const fileBlocks = await Promise.all(
      textFiles.map(async (f) => {
        if (!f.symbol || !root) return fileBlock(fresh.get(f.id) ?? f);
        const now = await codeIntel.readSymbol(root, f.symbol).catch(() => null);
        return fileBlock(now ? { ...f, text: now.text, lines: `${now.start}-${now.end}` } : f);
      }),
    );
    const selectionBlocks = await Promise.all(
      selections.map(async (f) =>
        selectionBlock({ ...f, text: await codeIntel.redact(f.text ?? "") }),
      ),
    );
    return {
      body,
      attached: [...allSnippetBlocks, ...selectionBlocks, ...refreshed, ...fileBlocks].join("\n\n"),
      images: files.flatMap((f) =>
        f.kind === "image" && f.url
          ? [{ type: "file" as const, mediaType: f.mediaType, url: f.url, filename: f.name }]
          : [],
      ),
    };
  };

  const clear = () => {
    setValue("");
    setFiles([]);
    setPickedSnippets([]);
    setPickedCommands([]);
  };

  const compare = () => {
    const names = [...files.map((f) => f.name), ...pickedSnippets.map((s) => `#${s.handle}`)];
    if (value.trim() || names.length > 0) {
      void gather(value.trim(), null).then(({ body, attached, images }) =>
        useCompareStore.setState({ draft: { text: body, attached, images, names } }),
      );
      clear();
    }
    useChatStore.getState().live.openCompare();
  };

  const submit = () => {
    if (isBusy) return;
    const trimmed = value.trim();
    if (
      !trimmed &&
      files.length === 0 &&
      pickedSnippets.length === 0 &&
      pickedCommands.length === 0
    )
      return;

    // Slash-command interception. `/plan` toggles plan mode; `/init` rewrites
    // the prompt to the MAURF.md scan template before sending.
    let effectiveText = trimmed;
    let commandMarker: string | null = null;
    let commandSource = trimmed;
    if (pickedCommands.length > 0 && !trimmed.startsWith("/") && !trimmed.startsWith("#")) {
      commandSource = `#${pickedCommands[0].name} ${trimmed}`.trim();
    }
    if (commandSource.startsWith("/") || commandSource.startsWith("#")) {
      const outcome = tryRunSlashCommand(commandSource);
      if (outcome.kind === "handled") {
        setValue("");
        if (outcome.toast) console.info(outcome.toast);
        return;
      }
      if (outcome.kind === "send-prompt") {
        effectiveText = outcome.prompt;
        if (outcome.commandName) {
          commandMarker = `<maurf-command name="${outcome.commandName}" />`;
        }
      }
    }

    if (!sessionId) return;
    useChatStore.getState().patchAgentMeta({ hitStepCap: false, compactionNotice: null });
    void (async () => {
      const { body, attached, images } = await gather(effectiveText, sessionId);
      const composed = [commandMarker, attached, body].filter(Boolean).join("\n\n");
      const parts: MessagePart[] = composed
        ? [{ type: "text", text: composed }, ...images]
        : images;
      const { getOrCreateChat } = await import("../store/chatRuntime");
      const chat = getOrCreateChat(sessionId);
      void chat.sendMessage({ role: "user", parts } as Parameters<
        typeof chat.sendMessage
      >[0]);
    })();
    clear();
    // Re-focus immediately after submit so the user can type a follow-up
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const stop = () => {
    if (!sessionId) return;
    // Lazy like submit: keeps chatRuntime out of the eager bundle.
    void import("../store/chatRuntime").then((m) => m.stopRun(sessionId));
  };

  const canSend =
    !isBusy &&
    (value.trim().length > 0 ||
      files.length > 0 ||
      pickedSnippets.length > 0 ||
      pickedCommands.length > 0);

  const ctx: ComposerCtx = {
    textareaRef,
    value,
    setValue,
    files,
    addFiles,
    attachFileByPath,
    attachSymbol,
    removeFile,
    pickedSnippets,
    addSnippet,
    removeSnippet,
    pickedCommands,
    addCommand,
    removeCommand,
    isBusy,
    submit,
    compare,
    stop,
    voice,
    canSend,
  };

  return <Ctx.Provider value={ctx}>{children}</Ctx.Provider>;
}

async function readAttachment(file: File): Promise<FileAttachment | null> {
  const id = `${file.name}-${file.size}-${file.lastModified}`;
  if (file.type.startsWith("image/")) {
    const url = await readAsDataURL(file);
    return {
      id,
      name: file.name,
      kind: "image",
      mediaType: file.type || "image/png",
      url,
      size: file.size,
    };
  }
  if (file.size > MAX_TEXT_INLINE) return null;
  const text = await codeIntel.redact(await file.text());
  return {
    id,
    name: file.name,
    kind: "text",
    mediaType: file.type || "text/plain",
    text,
    size: file.size,
  };
}

function readAsDataURL(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
