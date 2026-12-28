// What loom is doing right now, kept in ~/.loom/live so that another terminal can show it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Step = "ticket" | "build" | "check" | "review" | "hand over";
export type AgentEvent =
  | { kind: "says"; text: string }
  | { kind: "tool"; id: string; name: string; detail: string }
  | { kind: "result"; id: string; ok: boolean }
  | { kind: "tokens"; id: string; count: number };
export type Event = { at: number } & (
  | Exclude<AgentEvent, { kind: "tokens" }>
  | { kind: "loom" | "prompt"; text: string }
  | { kind: "check"; id: string; name: string }
);
export interface Now {
  number: number; title: string; agent: string; step: Step; startedAt: number; stepAt: number;
  round: number; rounds: number; tokens: number; allowed: number; added: number; removed: number;
}
export interface Past { number: number; title: string; how: "merged" | "review" | "owner" | "later"; text: string; at: number }
export interface Board { waiting: { number: number; title: string }[]; needs: { number: number; title: string; where: string }[] }
export interface State extends Board { project: string; startedAt: number; endedAt?: number; now?: Now; past: Past[]; release?: { url: string; at: number }; news?: { text: string; at: number }[] }

const place = (home: string, file: string) => join(home, "live", file);
export const LOG = "loom.log";

export class Recorder {
  readonly home: string;
  private readonly echo: boolean;
  private readonly tokens = new Map<string, number>();
  private readonly state: State;
  constructor(home: string, project: string, echo: boolean) {
    this.home = home;
    this.echo = echo;
    this.state = { project, startedAt: Date.now(), past: [], waiting: [], needs: [] };
    mkdirSync(join(home, "live"), { recursive: true });
    for (const f of [LOG, "events.jsonl", "diff.txt"]) writeFileSync(place(home, f), "");
    this.save();
  }
  private save(): void {
    const file = place(this.home, "state.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(this.state));
    renameSync(`${file}.tmp`, file);
  }
  private event(e: Record<string, unknown>): void { appendFileSync(place(this.home, "events.jsonl"), `${JSON.stringify({ at: Date.now(), ...e })}\n`); }

  /** A line for people, in the log and in the terminal when someone is there. */
  note(text: string): void {
    appendFileSync(place(this.home, LOG), `${text}\n`);
    if (this.echo) console.log(text);
  }
  say(text: string): void {
    this.note(`${new Date().toTimeString().slice(0, 5)}  #${this.state.now?.number ?? "?"}  ${text}`);
    this.event({ kind: "loom", text });
  }
  /** Something that happened on GitHub. */
  tell(text: string): void { this.state.news = [...(this.state.news ?? []), { text, at: Date.now() }].slice(-20); this.save(); this.note(text); }
  release(url: string): void { this.state.release = { url, at: Date.now() }; this.save(); this.note(`Everything is merged. Ready for main: ${url}`); }
  board(b: Board): void { Object.assign(this.state, b); this.save(); }

  begin(number: number, title: string): void {
    for (const f of ["events.jsonl", "diff.txt"]) writeFileSync(place(this.home, f), "");
    this.tokens.clear();
    const at = Date.now();
    this.state.now = { number, title, agent: "", step: "ticket", startedAt: at, stepAt: at, round: 1, rounds: 1, tokens: 0, allowed: 0, added: 0, removed: 0 };
    this.save();
  }
  step(step: Step, more: Partial<Now> = {}): void {
    if (this.state.now) Object.assign(this.state.now, { step, stepAt: Date.now() }, more);
    this.save();
  }
  prompt(text: string): void { this.event({ kind: "prompt", text }); }
  agent(e: AgentEvent): void {
    if (e.kind !== "tokens") { this.event({ ...e }); return; }
    // A tool may report the same message more than once while it grows.
    this.tokens.set(e.id, Math.max(e.count, this.tokens.get(e.id) ?? 0));
    if (this.state.now) this.state.now.tokens = [...this.tokens.values()].reduce((a, b) => a + b, 0);
    this.save();
  }
  /** Notes that a check started. Call what it returns when the check is over. */
  check(name: string): (ok: boolean) => void {
    const id = `check-${name}-${Date.now()}`;
    this.event({ kind: "check", id, name });
    return (ok) => this.event({ kind: "result", id, ok });
  }
  diff(text: string): void {
    writeFileSync(place(this.home, "diff.txt"), text);
    const lines = text.split("\n");
    const count = (sign: string) => lines.filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3))).length;
    if (this.state.now) Object.assign(this.state.now, { added: count("+"), removed: count("-") });
    this.save();
  }
  finish(how: Past["how"], text: string): void {
    const { now } = this.state;
    if (now) this.state.past = [{ number: now.number, title: now.title, how, text, at: Date.now() }, ...this.state.past].slice(0, 20);
    this.save();
  }
  end(): void { this.state.endedAt = Date.now(); this.save(); }
}

const read = (home: string, file: string): string => (existsSync(place(home, file)) ? readFileSync(place(home, file), "utf8") : "");
export const readState = (home: string): State | null => { const t = read(home, "state.json"); return t ? (JSON.parse(t) as State) : null; };
export const readLog = (home: string): string => read(home, LOG);
export const readDiff = (home: string): string => read(home, "diff.txt");
export const readEvents = (home: string): Event[] =>
  read(home, "events.jsonl").split("\n").flatMap((l) => { try { return [JSON.parse(l) as Event]; } catch { return []; } });
