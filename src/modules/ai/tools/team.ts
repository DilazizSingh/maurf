import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { native } from "../lib/native";
import type { ModelTarget } from "../lib/modelTarget";
import { delegates, useAgentsStore } from "../store/agentsStore";

/** What a plan's agents get besides their role's tools. They only exchange text:
 *  Rust (agent_bus.rs) signs, checks and limits every message. */
export const TEAM_TOOLS = [
  "ask_agent",
  "answer_agent",
  "handoff",
  "post_finding",
  "share_context",
  "read_context",
] as const;

const attempt = async (work: () => Promise<Record<string, unknown>>) => {
  try {
    return await work();
  } catch (e) {
    return { error: String(e instanceof Error ? e.message : e) };
  }
};

const title = z.string().min(1).max(160).describe("Short and specific: what it is about.");
const files = z.array(z.string()).max(20).optional().describe("The files it is about, relative to the project.");

/** `orchestrator` is the model that answers what no agent did. */
export function buildTeamTools(chat: string, orchestrator: () => ModelTarget): ToolSet {
  const tools: Record<(typeof TEAM_TOOLS)[number], ToolSet[string]> = {
    ask_agent: tool({
      description:
        "Ask another agent of this plan a question and wait for the answer. Only for what the code and the shared context don't tell you and your subtask depends on. When the agent can't answer, the orchestrator or the user does.",
      inputSchema: z.object({
        to: z.string().describe("The id of a subtask in your team, or 'orchestrator'."),
        question: z.string().min(1).describe("One question that makes sense without your context."),
      }),
      execute: ({ to, question }) =>
        attempt(async () => ({ answer: await native.busAsk(chat, to, question, orchestrator()) })),
    }),
    answer_agent: tool({
      description: "Answer a question another agent asked you (from team_update). It waits for this, so answer soon.",
      inputSchema: z.object({
        id: z.number().int().describe("The question's number."),
        answer: z.string().min(1).describe("Short and concrete. Say so if you don't know."),
      }),
      execute: ({ id, answer }) =>
        attempt(async () => {
          await native.busAnswer(chat, id, answer);
          return { sent: true };
        }),
    }),
    handoff: tool({
      description:
        "Pass work you found but that belongs to someone else to another agent, with what it needs to know. Not for your own subtask.",
      inputSchema: z.object({
        to: z.string().describe("The id of a subtask in your team, or of an agent (e.g. 'testing')."),
        title: z.string().min(1).max(200).describe("The work in one line."),
        work: z.string().min(1).describe("What to do and what you know about it: the other agent has not seen your chat."),
        files,
      }),
      execute: ({ to, title, work, files = [] }) =>
        attempt(async () => ({
          result: await native.busHandoff(chat, to, title, work, files, delegates(useAgentsStore.getState())),
        })),
    }),
    post_finding: tool({
      description:
        "Tell every agent of this plan something you found out that is useful to them, such as a pitfall or how something works here. Never secrets.",
      inputSchema: z.object({ title, text: z.string().min(1).max(3000), files }),
      execute: (item) => attempt(async () => ({ result: await native.busShare(chat, { kind: "finding", ...item }) })),
    }),
    share_context: tool({
      description:
        "Write to the plan's shared context, or update an item in it. To change an item, pass its id and the version you read; if someone changed it since, yours is kept as a conflict instead. Agents that use a contract are told when it changes. Never secrets.",
      inputSchema: z.object({
        kind: z
          .enum(["contract", "decision", "constraint", "file"])
          .describe(
            "contract: an interface others must follow, as exact code or schema; decision: a choice that affects others, with its reason; constraint: something everyone must keep to; file: what a file does, so others need not read it.",
          ),
        title,
        text: z.string().min(1).max(10000),
        files,
        id: z.string().optional().describe("The item to change, e.g. 'c3'. Leave out for a new one."),
        version: z.number().int().optional().describe("With id: the version you read."),
      }),
      execute: (item) => attempt(async () => ({ result: await native.busShare(chat, item) })),
    }),
    read_context: tool({
      description: "Read the plan's shared context: decisions, contracts, constraints, findings and file summaries.",
      inputSchema: z.object({
        query: z.string().max(400).optional().describe("Ids such as 'c1, c4', or words to look for. Leave out for what fits your subtask."),
      }),
      execute: ({ query }) => attempt(async () => ({ context: await native.busRead(chat, query ?? "") })),
    }),
  };
  return tools;
}
