import type { UIMessage } from "ai";
import { expect, it } from "vitest";
import type { ModelStamp } from "./modelOptions";
import { lastModelOf, modelSwitches } from "./modelSwitch";

const a: ModelStamp = { id: "a", label: "A", provider: "openai" };
const b: ModelStamp = { id: "b", label: "B", provider: "anthropic" };
const user = (id: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text: id }] });
const reply = (id: string, model?: ModelStamp, then?: ModelStamp): UIMessage => ({
  id,
  role: "assistant",
  metadata: model && { model },
  parts: then ? [{ type: "data-model", data: then }] : [],
});
const marks = (messages: UIMessage[], next: ModelStamp | null) => {
  const { before, end } = modelSwitches(messages, next);
  return { before: [...before].map(([id, m]) => `${id}:${m.id}`), end: end?.id ?? null };
};

it("marks the prompt whose reply came from another model", () => {
  const chat = [user("1"), reply("2", a), user("3"), reply("4", b), user("5"), reply("6", b)];
  expect(marks(chat, b)).toEqual({ before: ["3:b"], end: null });
});

it("shows a switch at the end until a prompt is sent, then above that prompt", () => {
  const chat = [user("1"), reply("2", a)];
  expect(marks(chat, b)).toEqual({ before: [], end: "b" });
  expect(marks([...chat, user("3")], b)).toEqual({ before: ["3:b"], end: null });
  expect(marks(chat, a)).toEqual({ before: [], end: null });
});

it("goes by the model that finished a reply", () => {
  const switched = reply("2", a, b);
  expect(lastModelOf(switched)).toEqual(b);
  expect(marks([user("1"), switched, user("3"), reply("4", b)], b)).toEqual({ before: [], end: null });
});

it("says nothing about replies from before models were saved", () => {
  expect(marks([user("1"), reply("2")], b)).toEqual({ before: [], end: null });
  expect(marks([user("1"), reply("2"), user("3"), reply("4", a)], a)).toEqual({ before: [], end: null });
});

it("leaves Auto's choices to the replies they were made for", () => {
  const chosen = { ...b, reason: "Debugging" };
  const chat = [user("1"), reply("2", a), user("3"), reply("4", chosen)];
  expect(marks(chat, null)).toEqual({ before: [], end: null });
  expect(marks([...chat, user("5"), reply("6", a)], a)).toEqual({ before: ["5:a"], end: null });
});
