// Where tickets live. This is the only part that talks to GitHub. Agents never do.
import type { Project } from "./project.ts";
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
const ours = (body: string | null): boolean => (body ?? "").includes("<!-- automatic");

export interface Ticket { number: number; title: string; body: string; url: string; comments: string[]; waitsFor: number[]; labels: string[]; open: boolean }
/** `id` is for loom, `text` for people: a link, or how to look at a branch. */
export interface Pull { id: string; text: string }
export interface Found { number: number; title: string; labels: string[]; by: string; byLoom: boolean }
export interface FoundPull { number: number; head: string; base: string; open: boolean; merged: boolean }
/** What the owner wrote about a pull request and loom hasn't dealt with yet. `until` is the time of the last one. */
export interface Feedback { ticket: number; pull: Pull; branch: string; said: string[]; until: string }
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
  /** Marks tickets as done whose branch the owner has merged by hand. */
  tidy(): Promise<void>;
  /** Open issues and the latest pull requests, or null when there is no GitHub. */
  recent(): Promise<{ issues: Found[]; pulls: FoundPull[] } | null>;
  feedback(): Promise<Feedback[]>;
  /** Answers in the pull request, and marks what the owner wrote as dealt with. */
  reply(to: Feedback, text: string): Promise<void>;
  /** What is going on in the project right now, for people and for the lead. */
  overview(): Promise<string>;
  openPull(p: { title: string; body: string; head: string; base: string }): Promise<Pull>;
  close(ticket: Ticket): Promise<void>;
  /** The checks GitHub runs on a commit. "none" when there are none. */
  checks(sha: string, expected: boolean): Promise<"pass" | "fail" | "none">;
  /** Merges exactly this commit. Returns the merge's commit, or null when it isn't possible. */
  merge(pull: Pull, sha: string, base: string): Promise<string | null>;
  /** Takes a merge back out of the base branch. */
  undo(merged: string, base: string, project: Project, message: string): Promise<void>;
  /** Proposes everything on the base branch for main. Returns the link when there is something new. */
  release(base: string, body: string): Promise<string | null>;
}

interface Issue { user?: { login: string }; author_association?: string; number: number; title: string; body: string | null; state: string; html_url: string; labels: { name: string }[]; pull_request?: unknown }
interface Comment { id?: number; body: string | null; author_association: string; user: { login: string }; created_at?: string; submitted_at?: string; path?: string; line?: number | null; diff_hunk?: string; issue_url?: string; pull_request_url?: string }
interface PullInfo { number: number; title: string; html_url: string; state: string; merged_at: string | null; updated_at: string; draft?: boolean; head: { ref: string; sha: string }; base: { ref: string }; user: { login: string } }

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
  let me: string | null = null;
  const whoAmI = async () => (me ??= (await run(["gh", "api", "user", "--jq", ".login"])).out.trim());
  const looked = new Map<number, string>(); // pull requests without anything new, by when they last changed
  const trusted = (who: string | undefined) => ["OWNER", "MEMBER", "COLLABORATOR"].includes(who ?? "");
  const short = (text: string | null, most = 300) => (text ?? "").replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, " ").trim().slice(0, most);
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
        .filter((c) => trusted(c.author_association) && !ours(c.body))
        .map((c) => `${c.user.login}: ${c.body}`);
      const body = (issue.body ?? "").replace(MARK, "").trimEnd();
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
    async create(title, body) { return (await api<Issue>("/issues", "POST", { title, body: `${body}\n\n${MARK}` })).number; },
    async tidy() {},
    async recent() {
      const [issues, pulls] = await Promise.all([api<Issue[]>("/issues?state=open&per_page=100"), api<PullInfo[]>("/pulls?state=all&sort=updated&direction=desc&per_page=50")]);
      return {
        issues: issues.filter((i) => !i.pull_request).map((i) => ({ number: i.number, title: short(i.title, 120), labels: i.labels.map((l) => l.name), by: i.user?.login ?? "someone", byLoom: ours(i.body) })),
        pulls: pulls.map((p) => ({ number: p.number, head: p.head.ref, base: p.base.ref, open: p.state === "open", merged: Boolean(p.merged_at) })),
      };
    },
    async feedback() {
      const open = (await api<PullInfo[]>("/pulls?state=open&sort=updated&direction=desc&per_page=50")).filter((p) => /^ticket\/\d+-/.test(p.head.ref) && looked.get(p.number) !== p.updated_at);
      const found: Feedback[] = [];
      for (const p of open) {
        const [talk, lines, reviews] = await Promise.all([api<Comment[]>(`/issues/${p.number}/comments?per_page=100`), api<Comment[]>(`/pulls/${p.number}/comments?per_page=100`), api<Comment[]>(`/pulls/${p.number}/reviews?per_page=100`)]);
        const who = await whoAmI();
        const mine = [...talk, ...lines, ...reviews].filter((c) => c.user.login === who).map((c) => ({ ...c, at: c.created_at ?? c.submitted_at ?? "" }));
        const heard = mine.map((c) => c.body?.match(/<!-- automatic heard:(\S+) -->/)?.[1] ?? "").sort().at(-1) ?? "";
        const fresh = mine.filter((c) => c.at > heard && c.body?.trim() && !ours(c.body)).sort((a, b) => (a.at < b.at ? -1 : 1));
        if (!fresh.length) { looked.set(p.number, p.updated_at); continue; }
        found.push({
          ticket: Number(p.head.ref.match(/\d+/)![0]), pull: { id: String(p.number), text: p.html_url }, branch: p.head.ref, until: fresh.at(-1)!.at,
          said: fresh.map((c) => `${c.path ? `About ${c.path}${c.line ? `, line ${c.line}` : ""}:\n${(c.diff_hunk ?? "").split("\n").slice(-6).map((l) => `    ${l}`).join("\n")}\n\n` : ""}${c.body!.trim()}`),
        });
        // Shows on GitHub, also on a phone, that it was heard. Not important enough to stop for.
        for (const c of talk.filter((t) => fresh.some((x) => x.id === t.id))) await api(`/issues/comments/${c.id}/reactions`, "POST", { content: "eyes" }).catch(() => {});
      }
      return found;
    },
    async reply({ pull, until }, text) { await api(`/issues/${pull.id}/comments`, "POST", { body: `${text}\n\n<!-- automatic heard:${until} -->` }); },
    async overview() {
      const [issues, pulls, talk, lines] = await Promise.all([
        api<Issue[]>("/issues?state=open&per_page=50&sort=updated"), api<PullInfo[]>("/pulls?state=all&sort=updated&direction=desc&per_page=20"),
        api<Comment[]>("/issues/comments?sort=updated&direction=desc&per_page=15"), api<Comment[]>("/pulls/comments?sort=updated&direction=desc&per_page=10"),
      ]);
      const open = pulls.filter((p) => p.state === "open").slice(0, 8);
      const checks = await Promise.all(open.map(async (p) => {
        const { check_runs: runs } = await api<{ check_runs: { name?: string; status: string; conclusion: string | null }[] }>(`/commits/${p.head.sha}/check-runs?per_page=100`);
        const bad = runs.filter((r) => r.status === "completed" && !["success", "neutral", "skipped"].includes(r.conclusion ?? ""));
        return !runs.length ? "no checks" : bad.length ? `checks fail: ${bad.map((r) => r.name ?? "?").join(", ")}` : runs.some((r) => r.status !== "completed") ? "checks still run" : "checks pass";
      }));
      const list = (title: string, all: string[]) => `${title}\n${all.length ? all.map((x) => `- ${x}`).join("\n") : "- none"}`;
      const tickets = issues.filter((i) => !i.pull_request);
      const said = [...talk, ...lines].filter((c) => !ours(c.body)).slice(0, 12);
      return [
        list("Open issues", tickets.map((i) => `#${i.number} ${short(i.title, 120)} [${i.labels.map((l) => l.name).join(", ") || "no label"}] by ${i.user?.login ?? "someone"}`)),
        list("Open pull requests", open.map((p, i) => `#${p.number} ${short(p.title, 120)}: ${p.head.ref} into ${p.base.ref}, ${p.draft ? "draft, " : ""}${checks[i]}`)),
        list("Finished lately", pulls.filter((p) => p.state !== "open").slice(0, 8).map((p) => `#${p.number} ${short(p.title, 120)}: ${p.merged_at ? `merged into ${p.base.ref}` : "closed without merging"}`)),
        // What strangers write in a public repo never reaches the lead.
        list("Latest comments", said.map((c) => `on #${(c.issue_url ?? c.pull_request_url ?? "").split("/").at(-1)} by ${c.user.login}: ${trusted(c.author_association) ? short(c.body) : "(text left out, because they are not part of this project)"}`)),
      ].join("\n\n");
    },
    async openPull(p) { const { html_url: text, number } = await api<{ html_url: string; number: number }>("/pulls", "POST", p); return { id: String(number), text }; },
    async close(ticket) {
      const ours = new Set<string>(Object.values(LABELS).map(([name]) => name));
      await api(`/issues/${ticket.number}/labels`, "PUT", { labels: ticket.labels.filter((l) => !ours.has(l)) });
      await api(`/issues/${ticket.number}`, "PATCH", { state: "closed" });
    },
    async checks(sha, expected) {
      const began = Date.now();
      for (;;) {
        const { check_runs: runs } = await api<{ check_runs: { status: string; conclusion: string | null }[] }>(`/commits/${sha}/check-runs?per_page=100`);
        if (runs.some((r) => r.status === "completed" && !["success", "neutral", "skipped"].includes(r.conclusion ?? ""))) return "fail";
        if (runs.length && runs.every((r) => r.status === "completed")) return "pass";
        const waited = Date.now() - began;
        if (!runs.length && (!expected || waited > 2 * 60_000)) return "none";
        if (waited > 30 * 60_000) return "fail";
        await new Promise((r) => setTimeout(r, 10_000));
      }
    },
    async merge({ id }, sha, base) {
      if ((await api<{ default_branch: string }>("")).default_branch === base) return null; // the main branch is the owner's, whatever it is called
      // Repos can switch off some ways of merging.
      for (const merge_method of ["squash", "merge", "rebase"]) {
        const r = await run(["gh", "api", "--method", "PUT", `repos/${repo}/pulls/${id}/merge`, "--input", "-"], { input: JSON.stringify({ sha, merge_method }), timeoutMs: 60_000 });
        if (r.ok) return (JSON.parse(r.out) as { sha: string }).sha;
        if (!/405|not allowed/i.test(r.err + r.out)) return null;
      }
      return null;
    },
    async undo(merged, base, project, message) { await project.push(await project.undo(merged, message), base); },
    async release(base, body) {
      const { default_branch: main } = await api<{ default_branch: string }>("");
      if (main === base) return null;
      const tree = async (b: string) => (await api<{ commit: { tree: { sha: string } } }>(`/commits/${encodeURIComponent(b)}`)).commit.tree.sha;
      const [a, b] = await Promise.all([tree(main), tree(base)]);
      if (a === b) return null;
      if ((await api<unknown[]>(`/pulls?state=open&base=${encodeURIComponent(main)}&head=${encodeURIComponent(`${repo.split("/")[0]}:${base}`)}`)).length) return null; // it grows by itself
      return (await api<{ html_url: string }>("/pulls", "POST", { title: "Release", body, head: base, base: main })).html_url;
    },
  };
}
