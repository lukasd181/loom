// One adapter per tool. Nothing outside this folder knows how a tool is started or what it prints.
//
// Every tool gets the same instructions on its input, works in the current folder,
// and writes its report to $LOOM_OUT/report.json. An adapter only covers what differs between tools.
import type { AgentEvent } from "../live.ts";
import { Stop, run } from "../system.ts";
import { claude } from "./claude.ts";
import { codex } from "./codex.ts";

export interface Usage { usd: number; tokens: number }
export interface Outcome {
  usage: Usage;
  /** The last thing it said. */
  answer?: string;
  /** Set when the tool itself failed, as opposed to building the wrong thing. */
  failure?: { kind: "login" | "limit" | "budget" | "other"; message: string };
}
export interface SignIn { ok: boolean; /** What the owner pays a month, when the tool says so. */ plan?: number; /** Why it can't be used. */ problem?: string }
export interface Agent {
  id: string;
  name: string;
  /** Two tools of the same company think alike, so they don't review each other. */
  company: string;
  /** Environment variables that sign it in with a subscription, for when the tool has no sign-in of its own. */
  login: string[];
  /** Shown when it isn't signed in. */
  loginHelp: string;
  install: { program: string; argv: string[] };
  signIn: string[];
  /** Whether it is installed and signed in with a subscription on this computer. */
  check(): Promise<SignIn>;
  /** Names of its models. Without a name the tool uses its own default. */
  models: { strong?: string; everyday?: string };
  /** False when the tool doesn't let agents commit. Then loom commits what they leave. */
  commits: boolean;
  /** `contained` is true when a container already limits what the tool can reach. */
  argv(options: { usd: number; model?: string; contained: boolean; out: string }): string[];
  /** Starts it for one answer in a conversation. It may read and search, but change nothing. */
  talk(options: { usd: number; model?: string }): string[];
  /** What a line it printed means, for the live screen. */
  events(line: string): AgentEvent[];
  read(result: { ok: boolean; out: string; err: string }): Outcome;
}

export const agents: Record<string, Agent> = { claude, codex };

export function agentNamed(name: string): Agent {
  const agent = agents[name];
  if (!agent) throw new Stop(`Loom does not know "${name}". It knows: ${Object.keys(agents).join(", ")}.`);
  return agent;
}
export const installed = async (agent: Agent): Promise<boolean> => (await run([agent.install.program, "--version"], { timeoutMs: 20_000 })).ok;
