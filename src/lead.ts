// The thinking behind the conversation. Each turn is one fresh run of the chosen tool: it gets the
// whole conversation and answers with JSON. Loom keeps the conversation, so the tool can be swapped at any time.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { agentNamed } from "./agents/index.ts";
import type { Box } from "./box.ts";
import { DEFAULTS } from "./config.ts";
import { clean } from "./screen.ts";
import { Spend } from "./spend.ts";
import { Stop } from "./system.ts";

export interface Turn { who: "owner" | "loom"; text: string }
export interface Question { ask: string; suggest: string; why: string }
export type Starter = "web" | "cli";
export interface Stack { use: Starter | "other"; name: string; why: string; others: { name: string; why: string }[] }
export interface Reply { say: string; questions: Question[]; stack: Stack | null; ready: boolean }
export interface PlanTicket { title: string; why: string; doneWhen: string[]; notIncluded: string[]; askIf: string[]; waitsFor: number[] }
export interface Plan { name: string; outcome: string; decisions: string[]; assumptions: string[]; tickets: PlanTicket[] }

/** `folder` holds the code when there is a project already. */
export interface Mind { box: Box; home: string; agent: string; folder?: string }

const prompt = (name: string): string => readFileSync(join(import.meta.dirname, "..", "prompts", `${name}.md`), "utf8");
const words = (x: unknown, most = 1500): string => (typeof x === "string" ? x.split("\n").map(clean).join("\n").trim().slice(0, most) : "");
const list = (x: unknown): string[] => (Array.isArray(x) ? x.map((i) => words(i)).filter(Boolean) : []);
const each = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? x.filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null) : []);

function json(text: string): Record<string, unknown> | null {
  try { return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as Record<string, unknown>; } catch { return null; }
}

export function readReply(text: string): Reply | null {
  const r = json(text);
  if (!r || typeof r.say !== "string") return null;
  const s = r.stack as Record<string, unknown> | null | undefined;
  const stack: Stack | null = s && typeof s === "object" && words(s.name)
    ? { use: s.use === "web" || s.use === "cli" ? s.use : "other", name: words(s.name), why: words(s.why), others: each(s.others).map((o) => ({ name: words(o.name), why: words(o.why) })).filter((o) => o.name) } : null;
  return {
    say: words(r.say), stack, ready: r.ready === true,
    questions: each(r.questions).map((q) => ({ ask: words(q.ask), suggest: words(q.suggest), why: words(q.why) })).filter((q) => q.ask).slice(0, 6),
  };
}

export function readPlan(text: string): Plan | null {
  const r = json(text);
  if (!r) return null;
  const tickets = each(r.tickets).map((t, i) => ({
    title: words(t.title, 120).replaceAll("\n", " "), why: words(t.why), doneWhen: list(t.doneWhen), notIncluded: list(t.notIncluded), askIf: list(t.askIf),
    waitsFor: Array.isArray(t.waitsFor) ? [...new Set(t.waitsFor.filter((n): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= i))] : [],
  }));
  if (!tickets.length || tickets.length > 12 || tickets.some((t) => !t.title || !t.doneWhen.length)) return null;
  const name = words(r.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return { name: name || "new-project", outcome: words(r.outcome), decisions: list(r.decisions), assumptions: list(r.assumptions), tickets };
}

async function think<T>(mind: Mind, text: string, read: (answer: string) => T | null): Promise<T> {
  const agent = agentNamed(mind.agent);
  const spend = new Spend(mind.home);
  let folder = mind.folder;
  if (!folder) {
    folder = join(mind.home, "empty");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
  }
  const login = agent.login.find((n) => process.env[n]);
  const out = join(mind.home, "lead");
  mkdirSync(out, { recursive: true });
  let ask = text;
  for (let i = 0; i < 2; i++) {
    const usd = Math.min(2, spend.allowance("planning", { ...DEFAULTS.limits, usdPerTicket: Infinity }));
    const r = await mind.box.run({ work: folder, out, secrets: login ? [login] : [], argv: agent.talk({ usd }), input: ask, timeoutMs: 10 * 60_000 });
    const { usage, failure, answer = "" } = agent.read(r);
    spend.add("planning", usage);
    if (r.timedOut) throw new Stop(`${agent.name} did not answer within 10 minutes.`);
    if (failure) throw new Stop(failure.kind === "login" ? `${agent.name} is not signed in. Start it once in a terminal, sign in, and come back.` : `${agent.name} could not answer: ${failure.message}`);
    const got = read(answer);
    if (got) return got;
    ask = `${text}\n\n# Your last answer could not be read\n\nIt was:\n\n${answer.slice(0, 3000)}\n\nAnswer again, with only the JSON object described above.`;
  }
  throw new Stop(`${agent.name} did not answer in a form loom can read. Say it again, or in other words.`);
}

const STACKS = `Recommend the best stack for this project as soon as you know enough to choose. Go by what the project needs: who runs it and where, whether it has to remember things or serve many people, and how little there is to maintain. Search the web when you are not sure that something is still current. Put it in "stack":

{ "use": "web", "name": "React, TypeScript and Vite", "why": "1 to 3 sentences about this project", "others": [{ "name": "an alternative", "why": "why not here" }] }

"use" is what loom can start and check today:
- "web": a website that runs in the browser without a server. React, TypeScript, Vite. It can remember things on that one device.
- "cli": a program for the terminal. TypeScript on Node.
- "other": everything else, such as a site with logins, a database or payments, a phone app, or another language.
Be honest: if "other" is what the project really needs, say so. Never squeeze a project into "web" or "cli" that will not work there.`;

const talk = (turns: Turn[]): string => turns.map((t) => `${t.who === "owner" ? "OWNER" : "LOOM"}: ${t.text}`).join("\n\n");

export function reply(mind: Mind, turns: Turn[], x: { stack: Stack | null; doing: string }): Promise<Reply> {
  const stack = mind.folder ? "The project exists already, and its code is in the current folder. Read what you need before you ask. Keep its stack, and leave \"stack\" null."
    : x.stack ? `Already agreed: ${x.stack.name}. Leave "stack" null.` : STACKS;
  return think(mind, `${prompt("lead").replace("{{STACK}}", () => stack)}\n# What loom is doing\n\n${x.doing}\n\n# The conversation so far\n\n${talk(turns)}`, readReply);
}

export function plan(mind: Mind, turns: Turn[], stack: Stack | null): Promise<Plan> {
  const where = mind.folder ? "The project's code is in the current folder. Read it first." : `The project starts from loom's "${stack!.use}" starter: ${stack!.name}. ${stack!.use === "web" ? "It has no server." : "It runs in the terminal."}`;
  return think(mind, `${prompt("plan")}\n# The project\n\n${where}\n\n# The conversation\n\n${talk(turns)}`, readPlan);
}

export const testsPrompt = (x: { ext: string; checks: string[]; test: string; report: string; tickets: string[]; problems: string[] }): string => [
  prompt("tests").replace("{{EXT}}", () => x.ext).replace("{{CHECKS}}", () => x.checks.map((c) => `\`${c}\``).join(", ")).replace("{{TEST}}", () => x.test).replace("{{REPORT}}", () => x.report),
  ...x.tickets,
  ...(x.problems.length ? [`\n# Your files so far are not right yet\n\nThey are in this folder. Fix every point:\n`, ...x.problems.map((p) => `- ${p}`)] : []),
].join("\n");
