// What happened to every ticket, to see whether loom really saves time. Kept in ~/.loom/numbers.jsonl.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Fact = { at: number; repo: string } & (
  | { kind: "planned"; numbers: number[]; ideaAt: number; minutes: number; /** The issue it came from. */ from?: number }
  | { kind: "ticket"; number: number; title: string; how: "merged" | "review" | "owner"; by: string; reviewer: string; rounds: number; tokens: number; startedAt: number; files: string[] }
  | { kind: "changed"; number: number }
  | { kind: "bad"; number: number }
  | { kind: "release"; url: string }
);
type New = Fact extends infer F ? (F extends Fact ? Omit<F, "at"> : never) : never;

export class Numbers {
  private readonly file: string;
  private readonly home: string;
  constructor(home: string) { this.home = home; this.file = join(home, "numbers.jsonl"); }
  add(fact: New): void { mkdirSync(this.home, { recursive: true, mode: 0o700 }); appendFileSync(this.file, `${JSON.stringify({ at: Date.now(), ...fact })}\n`); }
  all(repo?: string): Fact[] {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8").split("\n").flatMap((l) => { try { return [JSON.parse(l) as Fact]; } catch { return []; } }).filter((f) => !repo || f.repo === repo);
  }
  /** Files of merged tickets in which the owner found a problem. */
  held(repo: string): string[] {
    const all = this.all(repo);
    const bad = new Set(all.flatMap((f) => (f.kind === "bad" ? [f.number] : [])));
    return [...new Set(all.flatMap((f) => (f.kind === "ticket" && bad.has(f.number) ? f.files : [])))];
  }
  /** The first ticket loom merges by itself in a project, and every tenth after that, is shown to the owner. */
  show(repo: string): boolean { return this.all(repo).filter((f) => f.kind === "ticket" && f.how === "merged").length % 10 === 0; }
  /** Tickets merged since the last release. */
  sinceRelease(repo: string): { number: number; title: string }[] {
    const all = this.all(repo);
    return all.slice(all.findLastIndex((f) => f.kind === "release") + 1).flatMap((f) => (f.kind === "ticket" && f.how === "merged" ? [{ number: f.number, title: f.title }] : []));
  }
}

const span = (ms: number): string => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 90 ? `${m} min` : m < 48 * 60 ? `${(m / 60).toFixed(1)} hours` : `${(m / 1440).toFixed(1)} days`; };
const middle = (xs: number[]): number => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

export function summary(all: Fact[]): string {
  const tickets = all.filter((f) => f.kind === "ticket");
  if (!tickets.length) return "No ticket has been finished yet.";
  const of = (how: string) => new Set(tickets.filter((t) => t.how === how).map((t) => `${t.repo}#${t.number}`)).size;
  const merged = tickets.filter((t) => t.how === "merged");
  const plans = all.filter((f) => f.kind === "planned");
  const planned = plans.reduce((n, p) => n + p.numbers.length, 0);
  const lead = merged.flatMap((t) => { const p = plans.find((x) => x.repo === t.repo && x.numbers.includes(t.number)); return p ? [t.at - p.ideaAt] : []; });
  const first = tickets.filter((t) => t.rounds === 1).length;
  return [
    `Tickets: ${of("merged")} merged by loom, ${of("review")} handed to you, ${of("owner")} needed your answer`,
    `Right the first time: ${Math.round((first / tickets.length) * 100)}%`,
    ...(lead.length ? [`From idea to merged: ${span(middle(lead))} (the middle one)`] : []),
    ...(planned ? [`Your time in loom: ${(plans.reduce((n, p) => n + p.minutes, 0) / planned).toFixed(1)} min for each ticket (estimated, without the time you spend on GitHub)`] : []),
    `Changed after your comments: ${all.filter((f) => f.kind === "changed").length} times`,
    `Problems you found after loom merged: ${all.filter((f) => f.kind === "bad").length}`,
  ].join("\n");
}
