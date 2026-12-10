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
  /** For kind === "image": its thumbnail, a small data URL. */
  url?: string;
  /** For kind === "image": the stored copy Rust sends in its place. */
  imageId?: string;
  /** For kind === "image": still being decoded. */
  loading?: boolean;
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
  | {
      type: "file";
      mediaType: string;
      url: string;
      filename?: string;
      providerMetadata?: { maurf: { image: string } };
    };

const MAX_TEXT_INLINE = 200_000;
export const ATTACH_EXTENSIONS = [
  "png", "jpg", "jpeg", "webp", "gif",
  "txt", "md", "json", "yaml", "yml", "toml", "sh", "zsh", "bash", "py", "js", "jsx", "ts", "tsx", "rs", "go", "java", "c", "cpp", "h", "hpp", "html", "css", "csv", "log", "config", "conf", "ini", "dockerfile",
];
const MAX_IMAGES = 10;
const MAX_IMAGE_MB = 30;
const IMAGE_NAME = /\.(png|jpe?g|jfif|webp|gif|bmp|tiff?|heic|heif|avif|ico|svg)$/i;

/** What Rust gives back for an attached image (modules/ai_images.rs). */
type Attached = { id: string; mediaType: string; thumb: string };
type ImageSource = { name: string; size: number | null; load: () => Promise<Attached> };

const isImageFile = (f: File) => f.type.startsWith("image/") || IMAGE_NAME.test(f.name);
const baseName = (path: string) => path.split(/[\\/]/).pop() || path;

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
  addFiles: (list: FileList | File[] | null) => Promise<void>;
  /** Attach a file by absolute path — used by the file explorer's "Attach to Agent". */
  attachFileByPath: (path: string) => Promise<void>;
  /** Picked or dropped files: images by their content, the rest as text. */
  attachPaths: (paths: string[]) => Promise<void>;
  /** Why an attachment was refused, shown above the input. */
  notice: string | null;
  dismissNotice: () => void;
  /** Set while the chat's model is known not to read images. */
  setVisionGap: (gap: boolean) => void;
  attachSymbol: (root: string, symbol: SymbolHit) => Promise<void>;
  removeFile: (id: string) => void;
  pickedSnippets: Snippet[];
  addSnippet: (s: Snippet) => void;
  removeSnippet: (id: string) => void;
  pickedCommands: SlashCommandMeta[];
  addCommand: (c: SlashCommandMeta) => void;
  removeCommand: (name: string) => void;
  isBusy: boolean;
  /** "drop" sends without the images, "force" sends them to a model that may not read them. */
  submit: (images?: "drop" | "force") => void;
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
  // Drop and attach handlers outlive a render; they count images from here.
  const filesRef = useRef(files);
  filesRef.current = files;
  const [notice, setNotice] = useState<string | null>(null);
  const [visionGap, setVisionGap] = useState(false);
  const hasImages = files.some((f) => f.kind === "image");
  const loadingImages = files.some((f) => f.loading);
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
        void attachPaths([path]);
      }
    };
    window.addEventListener("maurf:ai-attach-file", onAttach);
    return () => window.removeEventListener("maurf:ai-attach-file", onAttach);
    // attachPaths is stable for our purposes (closes over setters and refs only)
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

  /** A loading tile at once for each; Rust decodes and shrinks off the UI thread. */
  const addImages = (sources: ImageSource[]) => {
    const problems: string[] = [];
    const fits = sources.filter((s) => {
      if (s.size === null || s.size <= MAX_IMAGE_MB * 1024 * 1024) return true;
      problems.push(`${s.name} is ${Math.round(s.size / 1024 / 1024)} MB; images can be up to ${MAX_IMAGE_MB} MB.`);
      return false;
    });
    const room = Math.max(0, MAX_IMAGES - filesRef.current.filter((f) => f.kind === "image").length);
    if (fits.length > room)
      problems.push(`Up to ${MAX_IMAGES} images per message: ${fits.length - room} not attached.`);
    setNotice(problems.length ? problems.join(" ") : null);
    for (const s of fits.slice(0, room)) {
      const tile: FileAttachment = {
        id: `img-${crypto.randomUUID()}`,
        name: s.name,
        kind: "image",
        mediaType: "image/jpeg",
        size: s.size ?? 0,
        loading: true,
      };
      filesRef.current = [...filesRef.current, tile];
      setFiles((prev) => [...prev, tile]);
      s.load().then(
        (a) =>
          setFiles((prev) =>
            prev.map((f) =>
              f.id === tile.id
                ? { ...f, loading: false, url: a.thumb, imageId: a.id, mediaType: a.mediaType }
                : f,
            ),
          ),
        (e) => {
          setFiles((prev) => prev.filter((f) => f.id !== tile.id));
          setNotice((n) => [n, `${s.name} wasn't attached: ${String(e)}`].filter(Boolean).join(" "));
        },
      );
    }
  };

  const attachPaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    const images = await invoke<boolean[]>("ai_image_sniff", { paths }).catch(() => [] as boolean[]);
    addImages(
      paths
        .filter((_, i) => images[i])
        .map((path) => ({
          name: baseName(path),
          size: null,
          load: () => invoke<Attached>("ai_image_attach_path", { path }),
        })),
    );
    for (const path of paths.filter((_, i) => !images[i]))
      await attachFileByPath(path.replace(/\\/g, "/"));
  };

  const addFiles = async (list: FileList | File[] | null) => {
    if (!list) return;
    const all = Array.from(list);
    addImages(
      all.filter(isImageFile).map((f) => ({
        name: f.name || "Pasted image",
        size: f.size,
        load: async () =>
          invoke<Attached>("ai_image_attach_bytes", new Uint8Array(await f.arrayBuffer())),
      })),
    );
    const next: FileAttachment[] = [];
    for (const f of all.filter((f) => !isImageFile(f))) {
      if (!checkReadable(f.name).ok) {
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
      const name = path.split("/").pop() || path;
      if (result.kind !== "text") {
        setNotice(
          result.kind === "binary"
            ? `${name} wasn't attached: only images (PNG, JPEG, WebP, GIF) and text files can be.`
            : `${name} is too large to attach.`,
        );
        return;
      }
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
  const gather = async (text: string, resend: string | null, list = files) => {
    const textFiles = list.filter((f) => f.kind === "text");
    const selections = list.filter((f) => f.kind === "selection");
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
      images: list.flatMap((f) =>
        f.kind === "image" && f.url && f.imageId
          ? [
              {
                type: "file" as const,
                mediaType: f.mediaType,
                url: f.url,
                filename: f.name,
                providerMetadata: { maurf: { image: f.imageId } },
              },
            ]
          : [],
      ),
    };
  };

  const clear = () => {
    setValue("");
    setFiles([]);
    setNotice(null);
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

  const submit = (images?: "drop" | "force") => {
    if (isBusy || loadingImages) return;
    // The warning above the input offers the ways on.
    if (hasImages && visionGap && images !== "drop" && images !== "force") return;
    const sending = images === "drop" ? files.filter((f) => f.kind !== "image") : files;
    const trimmed = value.trim();
    if (
      !trimmed &&
      sending.length === 0 &&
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
      const { body, attached, images } = await gather(effectiveText, sessionId, sending);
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
    !loadingImages &&
    !(hasImages && visionGap) &&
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
    attachPaths,
    notice,
    dismissNotice: () => setNotice(null),
    setVisionGap,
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

