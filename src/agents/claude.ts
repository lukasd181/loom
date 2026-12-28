import type { AgentEvent } from "../live.ts";
import { run, withoutKeys } from "../system.ts";
import type { Agent, Outcome } from "./index.ts";

interface Tokens { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number }
interface Block { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; is_error?: boolean }
interface Line { type?: string; message?: { id?: string; content?: Block[] | string; usage?: Tokens } }
interface Report {
  type?: string;
  subtype?: string; is_error?: boolean; result?: unknown; total_cost_usd?: number;
  usage?: Tokens;
}

const parse = <T>(line: string): T | null => { try { return JSON.parse(line) as T; } catch { return null; } };
const sum = (u: Tokens = {}): number => (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
const about = (input: Record<string, unknown> = {}): string => {
  const what = input.file_path ?? input.notebook_path ?? input.command ?? input.pattern ?? input.url ?? input.query ?? input.skill ?? input.description ?? "";
  return String(what).replace(/^.*\/ticket-\d+\/(work|out)\//, "").replace(/^\/work\//, "").slice(0, 500);
};

export const claude: Agent = {
  id: "claude",
  name: "Claude Code",
  company: "Anthropic",
  // Not ANTHROPIC_API_KEY: that is paid by use, on top of the subscription.
  login: ["CLAUDE_CODE_OAUTH_TOKEN"],
  loginHelp: "Start claude once in a terminal and sign in. With --docker: run claude setup-token, and put CLAUDE_CODE_OAUTH_TOKEN=<the token> in ~/.loom/env",
  install: { program: "claude", argv: ["npm", "install", "-g", "@anthropic-ai/claude-code"] },
  signIn: ["claude", "auth", "login"],
  async check() {
    const r = await run(["claude", "auth", "status"], { timeoutMs: 20_000, env: withoutKeys(process.env) });
    if (!r.ok) return process.env.CLAUDE_CODE_OAUTH_TOKEN ? { ok: true } : { ok: false, problem: "not signed in" };
    const s = parse<{ authMethod?: string; subscriptionType?: string }>(r.out) ?? {};
    if (/api|console/i.test(s.authMethod ?? "")) return { ok: false, problem: "signed in with an API key, which is paid by use. Loom only uses subscriptions" };
    return { ok: true, ...(s.subscriptionType === "pro" ? { plan: 20 } : {}) };
  },
  models: { strong: "opus", everyday: "sonnet" },
  commits: true,
  argv: ({ usd, model, contained, out }) => [
    "claude", "--print", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
    "--max-budget-usd", usd.toFixed(2),
    ...(contained
      ? ["--permission-mode", "bypassPermissions"]
      : [ // Nothing else limits it, so Claude Code's own checks do. The owner's plugins, hooks and connected apps stay out.
        "--permission-mode", "auto", "--permission-prompts", "none", "--add-dir", out,
        "--setting-sources", "project", "--strict-mcp-config",
        "--settings", JSON.stringify({ permissions: { blockWritesOutsideWorkingDirectories: true } }),
      ]),
    ...(model ? ["--model", model] : []),
  ],
  talk: ({ usd, model }) => [
    "claude", "--print", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--max-budget-usd", usd.toFixed(2),
    "--tools", "Read,Grep,Glob,WebSearch,WebFetch", "--permission-mode", "auto", "--permission-prompts", "none",
    "--setting-sources", "project", "--strict-mcp-config", ...(model ? ["--model", model] : []),
  ],
  events(line): AgentEvent[] {
    const { type, message } = parse<Line>(line) ?? {};
    if ((type !== "assistant" && type !== "user") || !Array.isArray(message?.content)) return [];
    const events = message.content.flatMap((b): AgentEvent[] =>
      type === "user" ? (b.type === "tool_result" ? [{ kind: "result", id: b.tool_use_id ?? "", ok: !b.is_error }] : [])
      : b.type === "text" && b.text?.trim() ? [{ kind: "says", text: b.text.trim().slice(0, 4000) }]
      : b.type === "tool_use" ? [{ kind: "tool", id: b.id ?? "", name: b.name ?? "tool", detail: about(b.input) }] : []);
    return type === "assistant" && message.id ? [...events, { kind: "tokens", id: message.id, count: sum(message.usage) }] : events;
  },
  read({ ok, out, err }): Outcome {
    const report = out.split("\n").findLast((l) => l.includes('"total_cost_usd"') && parse<Report>(l)?.type === "result");
    if (!report) {
      return { usage: { usd: 0, tokens: 0 }, failure: { kind: "other", message: (err || out).trim().slice(-400) || "it stopped without an answer" } };
    }
    return outcome(parse<Report>(report)!, ok, err);
  },
};

function outcome(report: Report, ok: boolean, err: string): Outcome {
  const usage = { usd: report.total_cost_usd ?? 0, tokens: sum(report.usage) };
  if (/max_budget/.test(report.subtype ?? "")) return { usage, failure: { kind: "budget", message: "it reached its spending limit" } };
  if (ok && !report.is_error) return { usage, answer: String(report.result ?? "") };
  const message = String(report.result ?? report.subtype ?? err).slice(-400);
  const kind = /authenticat|api key|sign(ed)? in|log(ged)? ?in|credit balance/i.test(message) ? "login" : /limit|overloaded|529|rate/i.test(message) ? "limit" : "other";
  return { usage, failure: { kind, message } };
}
