import type { AgentEvent } from "../live.ts";
import { run, withoutKeys } from "../system.ts";
import type { Agent, Outcome } from "./index.ts";

interface Item { id?: string; type?: string; text?: string; message?: string; command?: string; exit_code?: number | null; status?: string; changes?: { path?: string }[]; query?: string }
interface Line { type?: string; item?: Item; message?: string; error?: { message?: string }; usage?: { input_tokens?: number; output_tokens?: number } }

const parse = (line: string): Line | null => { try { return JSON.parse(line) as Line; } catch { return null; } };
// The owner's own Codex settings, rules and connected apps stay out.
const ALONE = ["--json", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check"];

export const codex: Agent = {
  id: "codex",
  name: "Codex",
  company: "OpenAI",
  login: [],
  loginHelp: "Sign in with: codex login",
  install: { program: "codex", argv: ["npm", "install", "-g", "@openai/codex"] },
  signIn: ["codex", "login"],
  async check() {
    const r = await run(["codex", "login", "status"], { timeoutMs: 20_000, env: withoutKeys(process.env) });
    if (!r.ok) return { ok: false, problem: "not signed in" };
    return /ChatGPT/.test(r.out + r.err) ? { ok: true } : { ok: false, problem: "signed in with an API key, which is paid by use. Loom only uses subscriptions" };
  },
  models: {},
  commits: false,
  argv: ({ model, contained, out }) => [
    "codex", "exec", ...ALONE,
    ...(contained ? ["--dangerously-bypass-approvals-and-sandbox"] : ["--sandbox", "workspace-write", "--add-dir", out, "-c", "sandbox_workspace_write.network_access=true"]),
    ...(model ? ["--model", model] : []), "-",
  ],
  talk: ({ model }) => ["codex", "exec", ...ALONE, "--sandbox", "read-only", ...(model ? ["--model", model] : []), "-"],
  events(line): AgentEvent[] {
    const l = parse(line);
    if (l?.type === "turn.completed") return [{ kind: "tokens", id: "turn", count: (l.usage?.input_tokens ?? 0) + (l.usage?.output_tokens ?? 0) }];
    const i = l?.item;
    if (!i || (l.type !== "item.started" && l.type !== "item.completed")) return [];
    const id = i.id ?? "";
    const over = l.type === "item.completed";
    if (i.type === "agent_message") return over && i.text?.trim() ? [{ kind: "says", text: i.text.trim().slice(0, 4000) }] : [];
    if (i.type === "command_execution") return over ? [{ kind: "result", id, ok: i.exit_code === 0 }] : [{ kind: "tool", id, name: "Bash", detail: String(i.command ?? "").slice(0, 500) }];
    if (i.type === "file_change" && over) return [{ kind: "tool", id, name: "Edit", detail: (i.changes ?? []).map((c) => c.path).join(", ").slice(0, 500) }, { kind: "result", id, ok: i.status !== "failed" }];
    if (i.type === "web_search" && over) return [{ kind: "tool", id, name: "Search", detail: String(i.query ?? "").slice(0, 500) }, { kind: "result", id, ok: true }];
    return [];
  },
  read({ ok, out, err }): Outcome {
    const lines = out.split("\n").flatMap((l) => parse(l) ?? []);
    const usage = { usd: 0, tokens: lines.reduce((n, l) => n + (l.type === "turn.completed" ? (l.usage?.input_tokens ?? 0) + (l.usage?.output_tokens ?? 0) : 0), 0) };
    const failed = lines.findLast((l) => l.type === "turn.failed" || l.type === "error");
    const done = lines.some((l) => l.type === "turn.completed");
    if (ok && done) return { usage, answer: lines.findLast((l) => l.type === "item.completed" && l.item?.type === "agent_message")?.item?.text ?? "" };
    const message = String(failed?.error?.message ?? failed?.message ?? (err.trim() || "it stopped without an answer")).slice(-400);
    const kind = /usage limit|rate limit|429|quota|overloaded|at capacity/i.test(message) ? "limit" : /not logged in|log ?in|401|unauthorized|token.*(expired|invalid)/i.test(message) ? "login" : "other";
    return { usage, failure: { kind, message } };
  },
};
