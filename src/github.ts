// Where tickets live. This is the only part that talks to GitHub. Agents never do.
import { Stop, run } from "./system.ts";

export const LABELS = {
  ready: ["ready", "0E8A16", "Can be built now"],
  working: ["in progress", "FBCA04", "Being built"],
  review: ["in review", "1D76DB", "The pull request is open"],
  owner: ["needs you", "D93F0B", "Set aside. The last comment says why"],
} as const;
export type State = keyof typeof LABELS;
// Invisible on GitHub. It tells these comments from the ones the owner writes, since both are under the owner's name.
const MARK = "<!-- automatic -->";

export interface Ticket { number: number; title: string; body: string; url: string; comments: string[]; waitsFor: number[]; labels: string[]; open: boolean }
export interface Tracker {
  repo: string;
  prepare(): Promise<void>;
  ticket(number: number): Promise<Ticket>;
  /** Open tickets in one of these states, oldest first. */
  waiting(...states: State[]): Promise<number[]>;
  move(ticket: Ticket, to: State): Promise<void>;
  comment(ticket: Ticket, text: string): Promise<void>;
  /** A new ticket, not yet marked as ready. Returns its number. */
  create(title: string, body: string): Promise<number>;
  /** Closes tickets whose work the owner has merged, so that the ones waiting for them can start. */
  tidy(): Promise<void>;
  openPull(p: { title: string; body: string; head: string; base: string }): Promise<string>;
}

interface Issue { number: number; title: string; body: string | null; state: string; html_url: string; labels: { name: string }[]; pull_request?: unknown }
interface Comment { body: string; author_association: string; user: { login: string } }

export const waitsFor = (body: string): number[] =>
  [...(body.match(/^[\s>*_-]*waits for\b.*$/gim) ?? []).join(" ").matchAll(/#(\d+)/g)].map((m) => Number(m[1]));

export function github(repo: string): Tracker {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Stop(`"${repo}" is not a repo. Write it as owner/name.`);
  const api = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
    const r = await run(["gh", "api", "--method", method, `repos/${repo}${path}`, ...(body ? ["--input", "-"] : [])], { input: body ? JSON.stringify(body) : undefined, timeoutMs: 60_000 });
    if (/HTTP 401|gh auth login/.test(r.err)) throw new Stop("You are not signed in to GitHub any more. Start loom, type /login, and then /run.");
    if (!r.ok) throw new Stop(`GitHub refused ${method} ${path || "the repo"}: ${(r.err || r.out).trim().slice(-300)}`);
    return (r.out ? JSON.parse(r.out) : null) as T;
  };
  return {
    repo,
    async prepare() {
      const have = new Set((await api<{ name: string }[]>("/labels?per_page=100")).map((l) => l.name));
      for (const [name, color, description] of Object.values(LABELS)) if (!have.has(name)) await api("/labels", "POST", { name, color, description });
    },
    async ticket(number) {
      const issue = await api<Issue>(`/issues/${number}`);
      if (issue.pull_request) throw new Stop(`#${number} is a pull request, not a ticket.`);
      // Only people who can change the repo may instruct an agent.
      const comments = (await api<Comment[]>(`/issues/${number}/comments?per_page=100`))
        .filter((c) => ["OWNER", "MEMBER", "COLLABORATOR"].includes(c.author_association) && !c.body.includes(MARK))
        .map((c) => `${c.user.login}: ${c.body}`);
      const body = issue.body ?? "";
      return { number, title: issue.title, body, url: issue.html_url, comments, waitsFor: waitsFor(body), labels: issue.labels.map((l) => l.name), open: issue.state === "open" };
    },
    async waiting(...states) {
      const found = await Promise.all(states.map((s) => api<Issue[]>(`/issues?state=open&per_page=100&sort=created&direction=asc&labels=${encodeURIComponent(LABELS[s][0])}`)));
      return found.flat().filter((i) => !i.pull_request).map((i) => i.number).sort((a, b) => a - b);
    },
    async move(ticket, to) {
      const ours = new Set<string>(Object.values(LABELS).map(([name]) => name));
      const now = await api<Issue>(`/issues/${ticket.number}`);
      await api(`/issues/${ticket.number}/labels`, "PUT", { labels: [...now.labels.map((l) => l.name).filter((l) => !ours.has(l)), LABELS[to][0]] });
    },
    async comment(ticket, text) { await api(`/issues/${ticket.number}/comments`, "POST", { body: `${text}\n\n${MARK}` }); },
    async create(title, body) { return (await api<Issue>("/issues", "POST", { title, body })).number; },
    async tidy() {
      const open = (await api<Issue[]>(`/issues?state=open&per_page=100&labels=${encodeURIComponent(LABELS.review[0])}`)).filter((i) => !i.pull_request);
      if (!open.length) return;
      const merged = (await api<{ merged_at: string | null; head: { ref: string } }[]>("/pulls?state=closed&sort=updated&direction=desc&per_page=100")).filter((p) => p.merged_at);
      for (const { number } of open) if (merged.some((p) => p.head.ref.startsWith(`ticket/${number}-`))) await api(`/issues/${number}`, "PATCH", { state: "closed" });
    },
    async openPull(p) { return (await api<{ html_url: string }>("/pulls", "POST", p)).html_url; },
  };
}
