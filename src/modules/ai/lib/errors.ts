type ErrorDetails = {
  code: string | null;
  message: string;
};

const MAX_ERROR_LENGTH = 800;
const FALLBACK_ERROR =
  "The AI provider rejected the request. Check the selected model and provider settings, then try again.";

export function formatAiError(error: unknown): string {
  const details = extractErrorDetails(error);
  if (!details) return FALLBACK_ERROR;
  const message = sanitizeErrorMessage(details.message);
  if (!message) return FALLBACK_ERROR;
  const prefix = errorPrefix(details.code, message);
  return prefix ? `${prefix}: ${message}` : message;
}

function extractErrorDetails(
  value: unknown,
  depth = 0,
  seen = new Set<unknown>(),
): ErrorDetails | null {
  if (depth > 5 || value == null || seen.has(value)) return null;
  if (typeof value === "string") {
    const parsed = parseJson(value);
    if (parsed !== null) return extractErrorDetails(parsed, depth + 1, seen);
    return { code: null, message: value };
  }
  if (typeof value !== "object") return null;
  seen.add(value);

  const record = value as Record<string, unknown>;
  const code = stringValue(record.code);
  for (const key of ["error", "responseBody", "body", "data", "cause"]) {
    const nested = extractErrorDetails(record[key], depth + 1, seen);
    if (nested) return { code: nested.code ?? code, message: nested.message };
  }
  const message = stringValue(record.message);
  return message ? { code, message } : null;
}

function parseJson(value: string): unknown | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function sanitizeErrorMessage(message: string): string {
  const redacted = message
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(
      /\b(?:sk-(?:ant-|proj-)?|xai-|gsk_|nvapi-)[A-Za-z0-9_-]{8,}\b/g,
      "[redacted]",
    )
    .replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return redacted.length <= MAX_ERROR_LENGTH
    ? redacted
    : `${redacted.slice(0, MAX_ERROR_LENGTH - 3)}...`;
}

function errorPrefix(code: string | null, message: string): string | null {
  switch (code?.toLowerCase()) {
    case "model_not_found":
    case "not_found_error":
      return "Model unavailable";
    case "invalid_api_key":
    case "authentication_error":
      return "Authentication failed";
    case "insufficient_quota":
      return "Quota exceeded";
    case "rate_limit_exceeded":
    case "rate_limit_error":
      return "Rate limit reached";
  }
  return /\bmodel\b.*\b(?:limited preview|not available|not found)\b/i.test(
    message,
  )
    ? "Model unavailable"
    : null;
}

type HttpFailure = {
  code: string;
  message: (label: string, detail: string) => string;
};

const MODEL_GONE: HttpFailure = {
  code: "model_not_found",
  message: (_label, detail) =>
    `${detail || "This model is not offered."} Pick another model in AI settings → Models & API Keys.`,
};

// Codes are the ones errorPrefix already knows, so the prefix comes for free.
const HTTP_FAILURES: Record<number, HttpFailure> = {
  401: {
    code: "invalid_api_key",
    message: (label) =>
      `${label} rejected the API key. Paste a new one in AI settings → Models & API Keys.`,
  },
  402: {
    code: "insufficient_quota",
    message: (label, detail) =>
      detail || `Your ${label} account is out of credits.`,
  },
  404: MODEL_GONE,
  410: MODEL_GONE,
  429: {
    code: "rate_limit_exceeded",
    message: (label, detail) =>
      `${label} is limiting requests. Wait a moment and try again.${detail ? ` (${detail})` : ""}`,
  },
};

/** Wraps a provider's fetch so failures reach formatAiError as OpenAI-style
 *  errors with a clear message, whatever error shape the provider sends. */
export function withFriendlyHttpErrors(
  fetchImpl: typeof fetch,
  label: string,
): typeof fetch {
  return async (input, init) => {
    let res: Response;
    try {
      res = await fetchImpl(input, init);
    } catch (e) {
      if (
        init?.signal?.aborted ||
        (e as { name?: unknown } | null)?.name === "AbortError"
      )
        throw e;
      throw new Error(
        `Network error: couldn't reach ${label}. Check your internet connection and try again.`,
      );
    }
    if (res.ok) return res;
    const detail = providerDetail(await res.text().catch(() => ""));
    const known = HTTP_FAILURES[res.status];
    const error = known
      ? { code: known.code, message: known.message(label, detail) }
      : {
          message: `${label} returned error ${res.status}${detail ? `: ${detail}` : "."}`,
        };
    const headers = new Headers({ "content-type": "application/json" });
    const retryAfter = res.headers.get("retry-after");
    if (retryAfter) headers.set("retry-after", retryAfter);
    return new Response(JSON.stringify({ error }), {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  };
}

/** The readable part of an error body: OpenAI-style error.message, RFC 7807
 *  detail/title (NVIDIA's shape), or short plain text. */
function providerDetail(body: string): string {
  const parsed = parseJson(body);
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    const err = record.error as { message?: unknown } | string | undefined;
    const found = [
      typeof err === "string" ? err : err?.message,
      record.detail,
      record.message,
      record.title,
    ].find((v): v is string => typeof v === "string" && v.trim() !== "");
    return found?.trim() ?? "";
  }
  const text = body.trim();
  return text.length <= 300 && !text.startsWith("<") ? text : "";
}
