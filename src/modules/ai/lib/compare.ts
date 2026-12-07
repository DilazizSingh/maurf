// Compare: the same prompt with the same context goes to several models at once.
// Chat only: the models get no tools. Scores, totals and the judge are in Rust
// (ai_models/scores.rs and judge.rs).
import { invoke } from "@tauri-apps/api/core";
import { convertToModelMessages, generateId, pruneMessages, streamText, type UIMessage } from "ai";
import { toast } from "sonner";
import { usePreferencesStore } from "@/modules/settings/preferences";
import type { Preferences } from "@/modules/settings/store";
import { estimateCost } from "../config";
import { getOrCreateChat, liveSnapshot, personaOf, roleForNewTask } from "../store/chatRuntime";
import { chats, useChatStore } from "../store/chatStore";
import {
  type CompareColumn,
  EMPTY_DRAFT,
  patchColumn,
  patchRun,
  useCompareStore,
} from "../store/compareStore";
import { setUpModel } from "./agent";
import { openSession } from "./backgroundTasks";
import { formatAiError } from "./errors";
import { fetchCaps } from "./modelCaps";
import { withUsage } from "./nativeModel";
import {
  choiceOf,
  describeModel,
  type ModelChoice,
  type ModelGroup,
  type ModelRef,
  modelRef,
} from "./modelOptions";
import { pickContext, textOf } from "./promptContext";
import { targetOf } from "./routing";
import { withContext } from "./transport";

export const MAX_COMPARED = 4;

/** The models compared last that are still connected; without any, the first two
 *  of `likely` and the rest. */
export function chosenModels(saved: string[], likely: string[], groups: ModelGroup[]): string[] {
  const options = groups.flatMap((g) => g.options.map((o) => o.key));
  // A gateway's models count before its list is loaded.
  const connected = (key: string) =>
    options.includes(key) || groups.some((g) => g.remote && key.startsWith(`${g.remote}:`));
  return saved.length > 0
    ? saved.filter(connected).slice(0, MAX_COMPARED)
    : [...new Set([...likely, ...options])].filter(connected).slice(0, 2);
}

const INSTRUCTIONS = `You are Maurf, an AI coding assistant inside the user's code editor. Answer the user's last message in the chat, in markdown.
You have no tools here: you can't open more files, edit files or run commands, so never write tool calls. Work from what the conversation contains, and say what you would need to see when that isn't enough. Show code changes as code blocks that name their file; the user applies them.`;

/** One column is drawn per tick, so four streams cost the window what one does. */
const TICK_MS = 33;
type Written = Pick<CompareColumn, "text" | "thinking" | "firstMs">;
const unpainted = new Map<number, { id: string; written: Written }>();
let timer: ReturnType<typeof setTimeout> | undefined;

function tick(): void {
  timer = undefined;
  const next = unpainted.entries().next();
  if (next.done) return;
  const [at, { id, written }] = next.value;
  unpainted.delete(at);
  patchColumn(id, at, { ...written, state: "streaming" });
  timer = setTimeout(tick, TICK_MS);
}

function paint(id: string, at: number, written: Written): void {
  unpainted.set(at, { id, written });
  timer ??= setTimeout(tick, TICK_MS);
}

/** What the tokens cost in dollars; null when nobody told Maurf the price. */
export function costOf(
  ref: ModelRef,
  local: boolean,
  usage: Parameters<typeof estimateCost>[1],
): number | null {
  if (local || ref.model.endsWith(":free")) return 0;
  if (ref.provider === "openai-compatible" || ref.provider === "nvidia") return null;
  const id = ref.provider === "openrouter" ? ref.model.slice(ref.model.indexOf("/") + 1) : ref.model;
  return estimateCost(id, usage);
}

let stops: AbortController[] = [];

export const stopColumn = (at: number): void => stops[at]?.abort();
export const stopAll = (): void => {
  for (const s of stops) s.abort();
};

type Ready = Awaited<ReturnType<typeof setUpModel>>;

async function answer(
  id: string,
  at: number,
  ref: ModelRef,
  { model, caps, prepare, providerOptions }: Ready,
  messages: Parameters<Ready["prepare"]>[0],
  abortSignal: AbortSignal,
): Promise<void> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const written: Written = { text: "", thinking: "", firstMs: null };
  const end = (change: Partial<CompareColumn>) => {
    unpainted.delete(at);
    patchColumn(id, at, { ...written, totalMs: elapsed(), ...change });
  };
  let counted: Partial<CompareColumn> = {};
  try {
    const { fullStream } = streamText({
      model,
      system: prepare([]).system,
      messages,
      allowSystemInMessages: false,
      providerOptions: withUsage(providerOptions, { mode: "compare" }),
      abortSignal,
      onError: () => {},
    });
    for await (const part of fullStream) {
      if (part.type === "text-delta" || part.type === "reasoning-delta") {
        written.firstMs ??= elapsed();
        written[part.type === "text-delta" ? "text" : "thinking"] += part.text;
        paint(id, at, { ...written });
      } else if (part.type === "error") {
        throw part.error;
      } else if (part.type === "finish") {
        const { inputTokens, outputTokens, inputTokenDetails } = part.totalUsage;
        const known = inputTokens !== undefined && outputTokens !== undefined;
        counted = {
          inputTokens: inputTokens ?? null,
          outputTokens: outputTokens ?? null,
          cost: known
            ? costOf(ref, caps.local, {
                inputTokens,
                outputTokens,
                cachedInputTokens: inputTokenDetails?.cacheReadTokens ?? 0,
              })
            : null,
        };
      }
    }
    if (abortSignal.aborted) end({ state: "stopped" });
    else if (written.text.trim()) end({ ...counted, state: "done" });
    else end({ ...counted, state: "failed", error: "The model ended without an answer." });
  } catch (e) {
    end(abortSignal.aborted ? { state: "stopped" } : { state: "failed", error: formatAiError(e) });
  }
}

/** Sends the draft to the models behind `keys` (`ModelOption.key`). */
export async function runComparison(keys: string[]): Promise<void> {
  const { draft } = useCompareStore.getState();
  const { activeSessionId: sessionId, apiKeys: providerKeys, customEndpointKeys, live } =
    useChatStore.getState();
  const text = [draft.attached, draft.text.trim()].filter(Boolean).join("\n\n");
  if (!sessionId || keys.length < 2 || (!text && draft.images.length === 0)) return;

  const prefs = usePreferencesStore.getState();
  const models = keys.slice(0, MAX_COMPARED).map((key) => choiceOf<Preferences>(key, prefs));
  const refs = models.map((m) => modelRef(m.modelId, m.prefs));
  const prompt: UIMessage = {
    id: generateId(),
    role: "user",
    parts: [...(text ? [{ type: "text" as const, text }] : []), ...draft.images],
  };
  const history = getOrCreateChat(sessionId).messages;
  const id = generateId();
  stopAll();
  stops = models.map(() => new AbortController());
  const signals = stops.map((s) => s.signal);
  useCompareStore.setState({
    run: {
      id,
      sessionId,
      prompt,
      request: text,
      earlier: history
        .slice(-2)
        .map((m) => `${m.role}: ${textOf(m)}`)
        .join("\n\n"),
      notice: null,
      best: null,
      used: null,
      judge: null,
      columns: models.map((m) => ({
        model: describeModel(m.modelId, m.prefs),
        state: "waiting",
        text: "",
        thinking: "",
        error: null,
        firstMs: null,
        totalMs: null,
        inputTokens: null,
        outputTokens: null,
        cost: null,
        thumb: null,
        stars: null,
      })),
    },
  });
  const fail = (at: number, e: unknown) =>
    patchColumn(id, at, { state: "failed", error: formatAiError(e) });

  try {
    const windows = (await Promise.all(refs.map(fetchCaps))).map((c) => c.contextWindow);
    const bySize = windows.map((_, at) => at).sort((a, b) => windows[a] - windows[b]);
    const root = live.getWorkspaceRoot();
    const prompts = history.filter((m) => m.role === "user");
    const context = await withContext(
      liveSnapshot(),
      [...history, prompt],
      root
        ? pickContext({
            sessionId,
            root,
            ...models[bySize[0]],
            signals: live.getContextSignals(),
            prompt: text,
            earlier: prompts.slice(-2).map(textOf),
          }).then((built) => built?.text ?? null)
        : undefined,
    );
    patchRun(id, () => ({ request: textOf(context.messages[context.messages.length - 1]) }));
    let messages = pruneMessages({
      messages: await convertToModelMessages(context.messages, { ignoreIncompleteToolCalls: true }),
      reasoning: "all",
      emptyMessages: "remove",
    });
    // Cut to fit the smallest window first; what is left goes to every model.
    const ready: (Ready | null)[] = models.map(() => null);
    for (const at of bySize) {
      const { modelId, prefs: own } = models[at];
      try {
        const set = await setUpModel(
          {
            ...own,
            keys: providerKeys,
            customEndpointKeys,
            instructions: INSTRUCTIONS,
            agentPersona: personaOf(roleForNewTask(sessionId)),
            projectMemory: context.projectMemory,
            onFit: ({ notice }) =>
              notice && patchRun(id, (run) => ({ notice: run.notice ?? notice })),
          },
          modelId,
          {},
        );
        messages = (await set.fit({ messages })).messages;
        ready[at] = set;
      } catch (e) {
        fail(at, e);
      }
    }
    await Promise.all(
      ready.map((set, at) => set && answer(id, at, refs[at], set, messages, signals[at])),
    );
  } catch (e) {
    models.forEach((_, at) => void fail(at, e));
  }
  await save(id);
  if (usePreferencesStore.getState().compare.judge && !signals.some((s) => s.aborted))
    await judgeAnswers(id);
}

type Verdict = {
  best: number;
  scores: (number | null)[];
  reason: string;
  usage: {
    inputTokens?: { total?: number; cacheRead?: number };
    outputTokens?: { total?: number };
  } | null;
};

/** Has the model picked as judge compare the finished answers. */
export async function judgeAnswers(id = useCompareStore.getState().run?.id): Promise<void> {
  const { run } = useCompareStore.getState();
  const key = usePreferencesStore.getState().compare.judgeModel;
  if (!id || run?.id !== id || !key || run.judge?.state === "running") return;
  const finished = run.columns.flatMap((c, at) => (c.state === "done" ? [at] : []));
  if (finished.length < 2) return;
  const choice: ModelChoice<Preferences> = choiceOf(key, usePreferencesStore.getState());
  const model = describeModel(choice.modelId, choice.prefs);
  patchRun(id, () => ({ judge: { state: "running", model } }));
  try {
    const ref = modelRef(choice.modelId, choice.prefs);
    const [{ local }, verdict] = await Promise.all([
      fetchCaps(ref),
      invoke<Verdict>("ai_judge", {
        target: { ...targetOf(choice), label: model.label },
        earlier: run.earlier,
        request: run.request,
        answers: finished.map((at) => ({
          label: run.columns[at].model.label,
          text: run.columns[at].text,
        })),
      }),
    ]);
    const input = verdict.usage?.inputTokens?.total;
    const output = verdict.usage?.outputTokens?.total;
    const known = input !== undefined && output !== undefined;
    patchRun(id, () => ({
      judge: {
        state: "done",
        model,
        best: finished[verdict.best],
        scores: new Map(
          verdict.scores.flatMap((s, i) => (s === null ? [] : [[finished[i], s] as const])),
        ),
        reason: verdict.reason,
        tokens: known ? input + output : null,
        cost: known
          ? costOf(ref, local, {
              inputTokens: input,
              outputTokens: output,
              cachedInputTokens: verdict.usage?.inputTokens?.cacheRead ?? 0,
            })
          : null,
      },
    }));
    await save(id);
  } catch (e) {
    patchRun(id, () => ({ judge: { state: "failed", model, error: formatAiError(e) } }));
  }
}

/** One at a time, so that the last click is what stays. */
let saving: Promise<void> = Promise.resolve();

function save(id: string): Promise<void> {
  saving = saving.then(async () => {
    const { run } = useCompareStore.getState();
    if (run?.id !== id) return;
    const { columns, best, judge } = run;
    if (!columns.some((c) => c.text)) return;
    const answers = columns.map((c, at) => ({
      model: c.model,
      finished: c.state === "done",
      firstMs: c.firstMs,
      totalMs: c.totalMs,
      cost: c.cost,
      thumb: c.thumb,
      stars: c.stars,
      best: best === at,
      judgeBest: judge?.state === "done" && judge.best === at,
    }));
    await invoke("ai_scores_save", { comparison: { id, answers } });
    useCompareStore.setState((s) => ({ saves: s.saves + 1 }));
  }).catch((e) => void toast.error("Could not save the ratings", { description: String(e) }));
  return saving;
}

export function rate(
  id: string,
  at: number,
  rating: Partial<Pick<CompareColumn, "thumb" | "stars">>,
): void {
  patchColumn(id, at, rating);
  void save(id);
}

export function pickBest(id: string, at: number | null): void {
  patchRun(id, () => ({ best: at }));
  void save(id);
}

/** Why the chat can't take an answer right now. */
function blocked(sessionId: string): string | null {
  const chat = chats.get(sessionId);
  const last = chat?.messages[chat.messages.length - 1];
  const asking = last?.parts.some((p) => "state" in p && p.state === "approval-requested");
  if (asking) return "The agent waits for your approval in this chat.";
  const busy = chat?.status === "submitted" || chat?.status === "streaming";
  return busy ? "The agent is still working in this chat." : null;
}

/** Goes on in the chat with the prompt and this answer to it. */
export function takeAnswer(at: number): void {
  const { run } = useCompareStore.getState();
  if (!run || run.used !== null) return;
  const { sessions, activeSessionId } = useChatStore.getState();
  // The chat it was asked in may be gone by now.
  const sessionId = sessions.some((s) => s.id === run.sessionId) ? run.sessionId : activeSessionId;
  if (!sessionId) return;
  const reason = blocked(sessionId);
  if (reason) {
    toast.error("The answer was not added to the chat", { description: reason });
    return;
  }
  const { model, text } = run.columns[at];
  const add = () => {
    const chat = getOrCreateChat(sessionId);
    chat.messages = [
      ...chat.messages,
      run.prompt,
      { id: generateId(), role: "assistant", metadata: { model }, parts: [{ type: "text", text }] },
    ];
    patchRun(run.id, () => ({ used: at }));
    useCompareStore.setState({ draft: EMPTY_DRAFT });
    useChatStore.getState().focusInput();
  };
  if (sessionId === activeSessionId) {
    useChatStore.getState().setAiView("chat");
    add();
    return;
  }
  // Its messages are loaded by the time it is shown.
  const stop = useChatStore.subscribe((s) => {
    if (s.activeSessionId !== sessionId) return;
    stop();
    add();
  });
  // It could not be opened: opening it later must not add the answer.
  setTimeout(stop, 5_000);
  openSession(sessionId);
}
