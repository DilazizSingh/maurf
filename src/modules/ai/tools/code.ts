import { tool } from "ai";
import { z } from "zod";
import {
  type CodeQueryMode,
  type CodeQueryResult,
  codeIntel,
} from "@/modules/codeintel/lib/native";
import { resolvePath, type ToolContext } from "./context";

const DEFAULT_RESULTS = 40;
const MAX_RESULTS = 200;
const MAX_CONTEXT = 80;

const input = z.object({
  symbol: z
    .string()
    .min(1)
    .max(200)
    .describe(
      "Symbol name. Qualify a member to disambiguate: `Type::method` or `Class.method`.",
    ),
  path: z
    .string()
    .optional()
    .describe(
      "File where the symbol appears. With `line`, resolves the exact symbol written there (imports, qualifiers, scope).",
    ),
  line: z.number().int().min(1).optional().describe("1-based line in `path`."),
  max_results: z.number().int().min(1).max(MAX_RESULTS).optional(),
});

type Input = z.infer<typeof input>;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/** One compact line per hit; the model rarely needs more than this. */
export function formatResult(result: CodeQueryResult, cap: number) {
  const lines: string[] = [];
  for (const group of result.groups) {
    for (const hit of group.hits) {
      if (lines.length === cap) break;
      const context = hit.context ? `  (${clip(hit.context, MAX_CONTEXT)})` : "";
      const approx = hit.approximate ? "  ~approximate" : "";
      lines.push(`${group.rel}:${hit.line}  ${hit.kind}  ${hit.preview}${context}${approx}`);
    }
  }
  const shown = lines.length;
  return {
    symbol: result.symbol,
    definitions: result.targets
      .slice(0, 10)
      .map(
        (t) =>
          `${t.kind} ${t.container ? `${t.container}::` : ""}${t.name}  ${t.rel}:${t.line}`,
      ),
    ...(result.ambiguous && result.targets.length > 1
      ? {
          note: "Several definitions share this name; pass `path` and `line` (or `Type::name`) to pick one.",
        }
      : {}),
    ...(result.stale
      ? {
          stale:
            "The index was still applying recent file changes; run this again if a result looks out of date.",
        }
      : {}),
    total: result.total,
    approximate: result.approximate,
    files: result.groups.length,
    truncated: result.truncated || shown < result.total,
    results: lines,
  };
}

async function runQuery(ctx: ToolContext, mode: CodeQueryMode, args: Input) {
  const root = ctx.getWorkspaceRoot() ?? ctx.getCwd();
  if (!root) return { error: "no workspace folder is open" };
  let path: string | undefined;
  if (args.path) {
    try {
      path = resolvePath(args.path, ctx.getCwd() ?? root);
    } catch (e) {
      return { error: String(e) };
    }
  }
  const cap = Math.min(args.max_results ?? DEFAULT_RESULTS, MAX_RESULTS);
  try {
    const result = await codeIntel.query({
      root,
      mode,
      symbol: args.symbol,
      path,
      line: path ? args.line : undefined,
      limit: cap,
    });
    return { root, ...formatResult(result, cap) };
  } catch (e) {
    return { error: String(e), root };
  }
}

const SHARED =
  "Uses Maurf's local syntax index of the workspace (Rust, TypeScript/JavaScript, Python, Go). Results are `rel:line  kind  source-line`; links marked `~approximate` were matched by name only (dynamic dispatch, unknown receiver, several candidates) — verify them with read_file before editing. The index follows file changes as they happen and reflects unsaved editor buffers.";

export function buildCodeTools(ctx: ToolContext) {
  return {
    find_definition: tool({
      description: `Find where a symbol (function, type, method, constant, module) is defined. ${SHARED}`,
      inputSchema: input,
      execute: (args) => runQuery(ctx, "definition", args),
    }),
    find_references: tool({
      description: `Find every use of a symbol across the project: calls, type uses, imports and re-exports, plus its definition. Prefer this over grep for code navigation and before renaming or changing a signature. ${SHARED}`,
      inputSchema: input,
      execute: (args) => runQuery(ctx, "references", args),
    }),
    get_callers: tool({
      description: `List the call sites of a function or method, each with the calling function. ${SHARED}`,
      inputSchema: input,
      execute: (args) => runQuery(ctx, "callers", args),
    }),
  } as const;
}
