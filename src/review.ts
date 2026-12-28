// A fresh agent looks at every ticket after the checks pass. It can send work back or hold it for the owner.
// It can't let anything through that the risk rules hold.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ask, json, type Mind } from "./ask.ts";
import type { Ticket } from "./github.ts";

export interface Finding { where: string; problem: string; fix: string; must: boolean }
export interface Review { say: string; findings: Finding[]; hold: string; by: string }

const PROMPT = readFileSync(join(import.meta.dirname, "..", "prompts", "review.md"), "utf8");
const MOST = 80_000;
const words = (x: unknown): string => (typeof x === "string" ? x.trim().slice(0, 1500) : "");

export function readReview(text: string): Omit<Review, "by"> | null {
  const r = json(text);
  if (!r || typeof r.say !== "string" || !Array.isArray(r.findings)) return null;
  const findings = (r.findings as Record<string, unknown>[]).filter((f) => typeof f === "object" && f !== null)
    .map((f) => ({ where: words(f.where), problem: words(f.problem), fix: words(f.fix), must: f.must === true })).filter((f) => f.problem);
  return { say: words(r.say), findings, hold: words(r.hold) };
}

export async function review(mind: Mind, x: { ticket: Ticket; diff: string; wrote: string; key: string }): Promise<Review> {
  const cut = x.diff.length > MOST;
  const { got, by } = await ask(mind, "review", [
    PROMPT, `# Ticket ${x.ticket.number}: ${x.ticket.title}\n\n${x.ticket.body}`,
    `# The changes${cut ? " (only the first part, read the rest in the folder)" : ""}\n\n${x.diff.slice(0, MOST)}`,
  ].join("\n\n"), readReview, { wrote: x.wrote, key: x.key });
  return { ...got, by: by.name };
}
export const asProblem = (f: Finding): string => `The reviewer found this${f.where ? ` in ${f.where}` : ""}:\n${f.problem}${f.fix ? `\n\nWhat to do: ${f.fix}` : ""}`;
