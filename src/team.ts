// The owner's AI subscriptions, and who does what. Loom divides the work; the owner can change it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentNamed, agents, type Agent } from "./agents/index.ts";
import { Spend } from "./spend.ts";
import { Later, Stop } from "./system.ts";

export type Role = "plan" | "build" | "review";
export const ROLES: Record<Role, string> = { plan: "Plans and writes the tests", build: "Builds", review: "Reviews" };
export interface Team { /** What the owner pays a month for each tool. */ tools: Record<string, number>; /** Who the owner put on a job. */ choice: Partial<Record<Role, string>> }
export interface Pick { agent: Agent; model?: string }

const ALONE: Team = { tools: { claude: 20 }, choice: {} };
const HOUR = 3_600_000;

/** When a tool can be used again, from its own message. Without a time in it, an hour from now. */
export function backAt(message: string, now = Date.now()): number {
  const date = message.match(/try again at ([A-Z][a-z]{2}) (\d{1,2})[a-z]{2}, (\d{4}) (\d{1,2}:\d{2} [AP]M)/i);
  if (date) { const at = Date.parse(`${date[1]} ${date[2]}, ${date[3]} ${date[4]}`); if (at > now) return at; }
  const clock = message.match(/(?:try again|resets?)(?: at)? (\d{1,2})(?::(\d{2}))? ?([ap])m/i);
  if (clock) {
    const at = new Date(now);
    at.setHours((Number(clock[1]) % 12) + (clock[3]!.toLowerCase() === "p" ? 12 : 0), Number(clock[2] ?? 0), 0, 0);
    return at.getTime() > now ? at.getTime() : at.getTime() + 24 * HOUR;
  }
  return now + HOUR;
}

export class Crew {
  readonly home: string;
  constructor(home: string) { this.home = home; }
  private read<T>(file: string, otherwise: T): T { try { return JSON.parse(readFileSync(join(this.home, file), "utf8")) as T; } catch { return otherwise; } }
  private write(file: string, data: unknown): void {
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.home, `${file}.tmp`), JSON.stringify(data, null, 2));
    renameSync(join(this.home, `${file}.tmp`), join(this.home, file));
  }
  known(): boolean { return existsSync(join(this.home, "team.json")); }
  team(): Team {
    const { tools = {}, choice = {} } = this.read<Partial<Team>>("team.json", ALONE);
    const real = Object.fromEntries(Object.entries(tools).filter(([k]) => k in agents));
    return Object.keys(real).length ? { tools: real, choice } : ALONE;
  }
  save(team: Team): void { this.write("team.json", team); }

  /** Notes that a tool is at its limit, so that others take over until then. */
  limit(id: string, message: string): number {
    const until = backAt(message);
    this.write("limits.json", { ...this.read<Record<string, number>>("limits.json", {}), [id]: until });
    return until;
  }
  /** Until when a tool can't be used, or 0. */
  limitedUntil(id: string): number { const at = this.read<Record<string, number>>("limits.json", {})[id] ?? 0; return at > Date.now() ? at : 0; }

  /** Everyone who can do a job right now, best first. `wrote` built what has to be reviewed. */
  rank(role: Role, { wrote, wanted }: { wrote?: string; wanted?: string } = {}): Pick[] {
    const { tools, choice } = this.team();
    const spend = new Spend(this.home);
    const first = wanted ?? choice[role];
    const busy = (id: string) => spend.tool(id).tokens / Math.max(tools[id] ?? 0, 5); // how much of its room is used today
    const score = (id: string): number[] => [
      role === "review" && wrote && agentNamed(id).company === agentNamed(wrote).company ? 1 : 0, // a fresh pair of eyes comes before everything
      id === first ? 0 : 1,
      role === "build" ? busy(id) : -(tools[id] ?? 0),
    ];
    const ids = Object.keys(wanted && !(wanted in tools) ? { ...tools, [wanted]: 0 } : tools).filter((id) => !this.limitedUntil(id));
    return ids.map((id) => ({ id, by: score(id) })).sort((a, b) => a.by.map((x, i) => x - b.by[i]!).find((d) => d !== 0) ?? 0).map(({ id }) => {
      const agent = agentNamed(id);
      const model = role === "build" ? agent.models.everyday : agent.models.strong;
      return { agent, ...(model ? { model } : {}) };
    });
  }
  /** The best one, or the reason to wait. */
  first(role: Role, how: { wrote?: string; wanted?: string } = {}): Pick {
    const [pick] = this.rank(role, how);
    if (pick) return pick;
    const back = Math.min(...Object.keys(this.team().tools).map((id) => this.limitedUntil(id)));
    throw new Later(`every AI tool is at its limit until about ${new Date(back).toTimeString().slice(0, 5)}`);
  }
}

/** Reads what the owner typed after /team, and changes the team. Returns what to say, or null when it means something else. */
export function change(crew: Crew, words: string[]): string | null {
  const team = crew.team();
  const [a = "", b = ""] = words.map((w) => w.toLowerCase());
  if (a === "auto") { crew.save({ ...team, choice: {} }); return "Loom divides the work again."; }
  if (a in ROLES && b) {
    if (!(b in team.tools)) throw new Stop(`${b} is not on your team. You have: ${Object.keys(team.tools).join(", ")}.`);
    crew.save({ ...team, choice: { ...team.choice, [a]: b } });
    return `${ROLES[a as Role]}: ${agentNamed(b).name}.${a === "review" && Object.keys(team.tools).length > 1 ? " When it built something itself, another tool still reviews that." : ""}`;
  }
  if (a in agents && /^\$?\d+$/.test(b)) { crew.save({ ...team, tools: { ...team.tools, [a]: Number(b.replace("$", "")) } }); return `${agentNamed(a).name}: $${b.replace("$", "")} a month.`; }
  if (a in agents && b === "off") {
    const { [a]: _, ...tools } = team.tools;
    if (!Object.keys(tools).length) throw new Stop("That is the only one you have.");
    crew.save({ tools, choice: Object.fromEntries(Object.entries(team.choice).filter(([, id]) => id !== a)) });
    return `${agentNamed(a).name} is off the team.`;
  }
  return null;
}
