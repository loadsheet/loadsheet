import type { McpAdvice, McpAnswerContext, McpCall, McpToolResult } from "../types.ts";
import { answerText } from "./answer.ts";

/** What an HTTP client library or a backend hands back when a request fails, with the status as group 1. */
const HTTP_LINES: readonly RegExp[] = [
  // ofetch's FetchError: `[POST] "/api/orders": 500 Server Error`.
  /\[(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\]\s+"?[^\s"]*"?:\s*(\d{3})\b/,
  // axios.
  /\bRequest failed with status code (\d{3})\b/i,
  // `HTTP 500 Internal Server Error`, `HTTP/1.1 502 Bad Gateway`, `HTTP error! status: 404`.
  /\bHTTP(?:\/\d(?:\.\d)?)?(?:\s+error!?)?(?:\s+status:?)?\s+(\d{3})\b/i,
  // A bare status and reason phrase, alone or after `Error:`.
  /(?:^|:\s*)(\d{3})\s+(?:Bad Request|Unauthorized|Forbidden|Not Found|Method Not Allowed|Not Acceptable|Request Timeout|Conflict|Gone|Payload Too Large|Unprocessable (?:Entity|Content)|Too Many Requests|Internal Server Error|Server Error|Not Implemented|Bad Gateway|Service Unavailable|Gateway Timeout)\b/im,
  /\b(?:response\s+)?status(?:\s+code)?\s*[:=]?\s*(\d{3})\b/i,
];

// @nuxtjs/mcp-toolkit's `[404] Not Found` needs text on the same line and an explicit error flag.
const BRACKETED_HTTP_ERROR = /^[ \t]*\[([45]\d{2})\][ \t]+\S/m;

/** A request that never got a response; there is no status to show. */
const NETWORK =
  /\b(?:fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up)\b/;

const HTML_PAGE = /^\s*<(?:!doctype\s+html|html)\b/i;

/**
 * Words that tell the model what to do. The lookbehind keeps "re-check", "unchecked" and
 * "unexpected" from counting; `\b` keeps "checked" and "user" from counting.
 */
const NEXT_STEP = new RegExp(
  `(?<![\\w-])(?:${[
    "retry",
    "rerun",
    "try",
    "check",
    "use",
    "call",
    "pass",
    "provide",
    "specify",
    "choose",
    "pick",
    "select",
    "narrow",
    "include",
    "add",
    "remove",
    "wait",
    "verify",
    "ensure",
    "make sure",
    "change",
    "refresh",
    "visit",
    "go to",
    "enable",
    "install",
    "grant",
    "upgrade",
    "sign in",
    "log in",
    "authenticate",
    "reconnect",
    "contact",
    "ask",
    "did you mean",
    "one of",
    "instead",
    "expected",
    "must be",
    "should be",
    "(?:valid|allowed|possible|accepted|its) values?",
  ].join("|")})\\b`,
  "i",
);

/** `answer/raw-http-error` and `answer/error-no-next-step` on an error answer. */
export function answerErrorAdvice(call: McpCall, context: McpAnswerContext): McpAdvice[] {
  const text = errorText(call.result);
  const http = httpFailure(text, call.result.isError === true);
  if (!call.result.isError && !http) return [];
  if (hasNextStep(text, call.name, context)) return [];
  if (http) {
    return [
      {
        rule: "answer/raw-http-error",
        severity: "info",
        tool: call.name,
        message:
          "The answer passes on an HTTP failure as the backend sent it, without saying what the model should do next.",
        fix: "Catch the failed request in the tool and answer with what went wrong in the tool's terms and what to do next: the argument to change, the tool to call first, or whether a retry helps.",
        ...(http.status === undefined ? {} : { status: http.status }),
      },
    ];
  }
  return [
    {
      rule: "answer/error-no-next-step",
      severity: "info",
      tool: call.name,
      message: "The error answer names no next step, so the model can only guess or give up.",
      fix: "Say what to do next: the valid values, the argument to change, the tool to call first, or whether a retry helps.",
    },
  ];
}

/** The text the model reads for an error, or its structured content when there is no text. */
function errorText(result: McpToolResult): string {
  const text = answerText(result);
  if (text || result.structuredContent == null) return text;
  return JSON.stringify(result.structuredContent);
}

/**
 * Whether the text is an HTTP failure passed through: a client library's error line, a status and
 * reason phrase, a network error, an HTML error page or a JSON error body. An answer not marked as
 * an error counts only when the failure is all its text.
 */
function httpFailure(text: string, isError: boolean): { status?: number } | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (HTML_PAGE.test(trimmed)) {
    // A tool that fetches web pages answers with HTML; only an error page names a status.
    const page = statusIn(htmlHeading(trimmed));
    return isError || page.status !== undefined ? page : undefined;
  }
  const body = jsonErrorStatus(trimmed);
  if (body !== undefined) return { status: body };
  // A page that only mentions an HTTP error, such as a docs page about error handling, isn't one.
  if (!isError && (trimmed.length > 200 || trimmed.includes("\n"))) return undefined;
  const bracketed = isError ? BRACKETED_HTTP_ERROR.exec(trimmed) : null;
  const bracketedStatus = errorStatus(bracketed?.[1]);
  if (bracketed?.index === 0 && bracketedStatus !== undefined) return { status: bracketedStatus };
  for (const line of HTTP_LINES) {
    const status = errorStatus(line.exec(trimmed)?.[1]);
    if (status !== undefined) return { status };
  }
  if (bracketedStatus !== undefined) return { status: bracketedStatus };
  return NETWORK.test(trimmed) ? {} : undefined;
}

function errorStatus(digits: string | undefined): number | undefined {
  const status = Number(digits);
  return status >= 400 && status <= 599 ? status : undefined;
}

/** The status in an HTML error page's title or first heading, such as `<title>502 Bad Gateway</title>`. */
function htmlHeading(html: string): string {
  return /<title[^>]*>([^<]*)</i.exec(html)?.[1] ?? /<h1[^>]*>([^<]*)</i.exec(html)?.[1] ?? "";
}

function statusIn(text: string): { status?: number } {
  const status = errorStatus(/\b([45]\d\d)\b/.exec(text)?.[1]);
  return status === undefined ? {} : { status };
}

/** Keys a backend's JSON error body holds besides its status. */
const ERROR_BODY_KEYS = new Set([
  "statusCode",
  "status",
  "code",
  "error",
  "message",
  "statusMessage",
  "statusText",
  "detail",
  "title",
  "type",
  "path",
  "url",
  "timestamp",
  "requestId",
  "stack",
  "data",
]);

/**
 * The status of a backend's JSON error body, such as `{"statusCode":404,"message":"Not Found"}`:
 * an object made only of error-body keys, with a 4xx or 5xx status.
 */
function jsonErrorStatus(text: string): number | undefined {
  if (!text.startsWith("{")) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(body) || !Object.keys(body).every((key) => ERROR_BODY_KEYS.has(key)))
    return undefined;
  const error = isRecord(body.error) ? body.error : {};
  for (const value of [
    body.statusCode,
    body.status,
    body.code,
    error.statusCode,
    error.status,
    error.code,
  ]) {
    const status =
      typeof value === "number" || typeof value === "string"
        ? errorStatus(String(value))
        : undefined;
    if (status !== undefined) return status;
  }
  return undefined;
}

/** A verb that tells the model what to do, a list of valid values, or another listed tool by name. */
function hasNextStep(text: string, called: string, context: McpAnswerContext): boolean {
  if (NEXT_STEP.test(text)) return true;
  return (context.tools ?? []).some(
    (tool) =>
      tool.name !== called && new RegExp(`(?<![\\w-])${escape(tool.name)}(?![\\w-])`).test(text),
  );
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
