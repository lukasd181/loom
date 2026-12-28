// One adapter per tool. Nothing outside this folder knows which tool did the work.
//
// Every tool gets the same instructions on its input, works in the current folder, commits there,
// and writes its report to $LOOM_OUT/report.json. An adapter only covers what differs between tools.
import type { AgentEvent } from "../live.ts";
import { Stop } from "../system.ts";
import { claude } from "./claude.ts";

export interface Usage { usd: number; tokens: number }
export interface Outcome {
  usage: Usage;
  /** The last thing it said. */
  answer?: string;
  /** Set when the tool itself failed, as opposed to building the wrong thing. */
  failure?: { kind: "login" | "limit" | "budget" | "other"; message: string };
}
export interface Agent {
  name: string;
  /** Environment variables that sign it in. One of them has to be set. */
  login: string[];
  /** Shown when none is set. */
  loginHelp: string;
  /** Whether the tool already has a sign-in on this computer. */
  signedIn(): Promise<boolean>;
  /** `contained` is true when a container already limits what the tool can reach. */
  argv(options: { usd: number; model?: string; contained: boolean; out: string }): string[];
  /** Starts it for one answer in a conversation. It may read and search, but change nothing. */
  talk(options: { usd: number; model?: string }): string[];
  /** What a line it printed means, for the live screen. */
  events(line: string): AgentEvent[];
  read(result: { ok: boolean; out: string; err: string }): Outcome;
}

const agents: Record<string, Agent> = { claude };

export function agentNamed(name: string): Agent {
  const agent = agents[name];
  if (!agent) throw new Stop(`Loom has no adapter for "${name}". It has: ${Object.keys(agents).join(", ")}.`);
  return agent;
}
