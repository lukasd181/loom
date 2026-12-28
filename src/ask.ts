// One question to an AI tool that answers with JSON: for the conversation, the plan and the review.
// It may read the project's code but change nothing. When a tool is at its limit, the next one takes over.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Agent } from "./agents/index.ts";
import type { Box } from "./box.ts";
import { DEFAULTS } from "./config.ts";
import { Spend } from "./spend.ts";
import { Stop } from "./system.ts";
import { Crew, type Role } from "./team.ts";

/** `folder` holds the code when there is a project already. */
export interface Mind { box: Box; home: string; folder?: string }

export const json = (text: string): Record<string, unknown> | null => { try { return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as Record<string, unknown>; } catch { return null; } };

export async function ask<T>(mind: Mind, role: Role, text: string, read: (answer: string) => T | null, { wrote, key = "planning" }: { wrote?: string; key?: string } = {}): Promise<{ got: T; by: Agent }> {
  const crew = new Crew(mind.home);
  const spend = new Spend(mind.home);
  let folder = mind.folder;
  if (!folder) {
    folder = join(mind.home, "empty");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
  }
  const out = join(mind.home, "lead");
  mkdirSync(out, { recursive: true });
  let input = text;
  for (let tries = 0; tries < 2;) {
    const { agent, model } = crew.first(role, { wrote });
    const login = agent.login.find((n) => process.env[n]);
    const usd = Math.min(2, spend.allowance(key, { ...DEFAULTS.limits, usdPerTicket: Infinity }));
    const r = await mind.box.run({ work: folder, out, secrets: login ? [login] : [], argv: agent.talk({ usd, ...(model ? { model } : {}) }), input, timeoutMs: 10 * 60_000 });
    const { usage, failure, answer = "" } = agent.read(r);
    spend.add(key, usage, agent.id);
    if (r.timedOut) throw new Stop(`${agent.name} did not answer within 10 minutes.`);
    if (failure?.kind === "limit") { crew.limit(agent.id, failure.message); continue; } // the next one, or "wait" when there is none
    if (failure) throw new Stop(failure.kind === "login" ? `${agent.name} is not signed in. ${agent.loginHelp}` : `${agent.name} could not answer: ${failure.message}`);
    const got = read(answer);
    if (got) return { got, by: agent };
    tries++;
    input = `${text}\n\n# Your last answer could not be read\n\nIt was:\n\n${answer.slice(0, 3000)}\n\nAnswer again, with only the JSON object described above.`;
  }
  throw new Stop("The answer was not in a form loom can read. Say it again, or in other words.");
}
