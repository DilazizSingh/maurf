import type { UIMessage } from "ai";
import { expect, it } from "vitest";
import {
  hasFileChangesFrom,
  messageText,
  replaceVisibleText,
  turnEnd,
} from "./messageActions";

const user = (id: string, text: string): UIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});
const reply = (id: string, parts: unknown[]): UIMessage =>
  ({ id, role: "assistant", parts }) as UIMessage;

const edit = (state: string) => ({ type: "tool-edit", toolCallId: "t", state });

it("finds a turn's end at the next prompt", () => {
  const msgs = [user("a", "1"), reply("b", []), reply("c", []), user("d", "2")];
  expect(turnEnd(msgs, 0)).toBe(3);
  expect(turnEnd(msgs, 3)).toBe(4);
});

it("only counts file changes that ran", () => {
  const msgs = [user("a", "1"), reply("b", [edit("approval-requested")])];
  expect(hasFileChangesFrom(msgs, 0)).toBe(false);
  msgs.push(reply("c", [edit("output-available")]));
  expect(hasFileChangesFrom(msgs, 2)).toBe(true);
  expect(hasFileChangesFrom(msgs, 3)).toBe(false);
});

it("keeps the composer's context blocks when the typed text changes", () => {
  const raw =
    '<file name="a.ts" mediaType="text/plain">\nx\n</file>\n\nfix this ';
  expect(replaceVisibleText(raw, "fix this", "explain this")).toBe(
    '<file name="a.ts" mediaType="text/plain">\nx\n</file>\n\nexplain this',
  );
  expect(replaceVisibleText("<file>x</file>", "", "why")).toBe(
    "<file>x</file>\n\nwhy",
  );
  expect(replaceVisibleText("hello", "hello", "bye")).toBe("bye");
});

it("joins only text parts", () => {
  expect(
    messageText(
      reply("a", [
        { type: "text", text: "one" },
        edit("output-available"),
        { type: "text", text: "two" },
      ]),
    ),
  ).toBe("one\n\ntwo");
});
