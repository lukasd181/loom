// A small real Git project, with stand-ins for Docker, GitHub and Claude Code.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import type { Box, BoxRun } from "../src/box.ts";
import type { State, Ticket, Tracker } from "../src/github.ts";
import { waitsFor } from "../src/github.ts";
import { Recorder } from "../src/live.ts";
import { buildTicket, reworkTicket } from "../src/pipeline.ts";
import { run, Stop } from "../src/system.ts";

export interface Step { write?: Record<string, string | null>; uncommitted?: boolean; rewrite?: boolean; hang?: boolean; leak?: string; report?: unknown; error?: string; subtype?: string; usd?: number }
interface Call { argv: string[]; prompt: string; env: Record<string, string> }

export const TEST = 'import { test } from "node:test"; import assert from "node:assert/strict"; import { x } from "../src/x.mjs"; test("x", () => assert.equal(x, 2));\n';
export const GOOD: Record<string, string> = { "src/x.mjs": "export const x = 2;\n", "test/x.test.mjs": TEST };
const FILES = {
  "package.json": JSON.stringify({ name: "p", version: "1.0.0", scripts: { check: "node --test test/*.test.mjs" } }, null, 2),
  "src/x.mjs": "export const x = 1;\n",
  "test/old.test.mjs": 'import { test } from "node:test"; test("old", () => {});\n',
  "acceptance/7.test.mjs": 'import { test } from "node:test"; import assert from "node:assert/strict"; test("wanted", async () => assert.equal((await import("../src/x.mjs")).x, 2));\n',
  ".github/workflows/check.yml": "on: push\n",
};
const made: string[] = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

export function world({ plan = [{ write: GOOD }] as Step[], config = {}, files = {} as Record<string, string | null>, body = "Make x 2.", reviews = null as unknown[] | null, codex = null as unknown[] | null, meanwhile = null as Record<string, string> | null, offline = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loom-test-")));
  made.push(root);
  const path = (...p: string[]) => join(root, ...p);
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", path("app"), ...a], { encoding: "utf8" }).trim();
  const put = (all: Record<string, string | null>) => { for (const [f, text] of Object.entries(all)) if (text !== null) { mkdirSync(dirname(path("app", f)), { recursive: true }); writeFileSync(path("app", f), text); } else rmSync(path("app", f)); };
  mkdirSync(path("app"));
  put({ ...FILES, "loom.json": JSON.stringify({ install: "true", merge: "never", ...config }) });
  put(files);
  execFileSync("git", ["init", "-q", "-b", "develop", path("app")]);
  git("add", "-A"); git("commit", "-q", "-m", "start");
  execFileSync("git", ["clone", "-q", "--bare", path("app"), path("remote.git")]);
  const remote = (...a: string[]) => execFileSync("git", ["-C", path("remote.git"), ...a], { encoding: "utf8" }).trim();
  writeFileSync(path("plan"), JSON.stringify(plan));
  if (reviews) writeFileSync(path("plan.reviews"), JSON.stringify(reviews));
  if (codex) { writeFileSync(path("codex"), JSON.stringify(codex)); mkdirSync(path("home")); writeFileSync(path("home", "team.json"), JSON.stringify({ tools: { claude: 20, codex: 20 }, choice: { build: "claude" } })); }

  const boxes: BoxRun[] = [];
  const box: Box = {
    contained: true,
    ownLogin: false,
    async prepare() {},
    run(r) {
      boxes.push(r);
      const env: NodeJS.ProcessEnv = {
        CODEX: path("codex"), PATH: `${join(import.meta.dirname, "stand-ins")}:${join(import.meta.dirname, "stand-ins-codex")}:${process.env.PATH}`, HOME: path("agent-home"), PLAN: path("plan"), CALLS: path("calls"),
        GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@localhost", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@localhost",
        ...(r.out ? { LOOM_OUT: r.out } : {}), ...Object.fromEntries((r.secrets ?? []).map((s) => [s, process.env[s]])),
      };
      return run(r.argv, { cwd: r.work, env, input: r.input, timeoutMs: r.timeoutMs, onLine: r.onLine });
    },
  };
  const moves: State[] = [];
  const comments: string[] = [];
  const closed: number[] = [];
  const replies: string[] = [];
  const pulls: { title: string; body: string; head: string; base: string }[] = [];
  const tickets = new Map<number, Ticket>();
  const ticket = (number: number, more: Partial<Ticket> = {}) => tickets.set(number, { number, title: "Make x 2", body, url: "", comments: [], waitsFor: waitsFor(more.body ?? body), labels: ["ready"], open: true, ...more });
  ticket(7);
  const tracker: Tracker = {
    repo: "me/app",
    async prepare() {},
    async ticket(n) { return tickets.get(n)!; },
    async waiting() { return [...tickets.keys()]; },
    async move(_, to) { moves.push(to); },
    async comment(_, text) { comments.push(text); },
    async create() { return 8; },
    async tidy() {},
    async recent() { return null; },
    async feedback() { return []; },
    async reply(_, text) { replies.push(text); },
    async overview() { return ""; },
    async openPull(p) { pulls.push(p); return { id: p.head, text: "https://github.com/me/app/pull/1" }; },
    async close() { closed.push(7); },
    async checks() { if (offline) throw new Stop("GitHub is down"); return "none"; },
    async merge({ id }, sha, base) {
      if (meanwhile) { put(meanwhile); git("add", "-A"); git("commit", "-q", "-m", "meanwhile"); git("push", "-q", path("remote.git"), "HEAD:develop"); }
      const was = remote("rev-parse", base);
      const merged = remote("-c", "user.name=t", "-c", "user.email=t@example.com", "commit-tree", remote("merge-tree", "--write-tree", was, sha).split("\n")[0]!, "-p", was, "-m", id);
      remote("update-ref", `refs/heads/${base}`, merged);
      return merged;
    },
    async undo(merged, base, project, message) { await project.push(await project.undo(merged, message), base); },
    async release() { return null; },
  };
  return {
    path, git, put, remote, boxes, moves, comments, closed, replies, pulls, ticket,
    build: () => buildTicket({ tracker, box, home: path("home"), url: path("remote.git"), live: new Recorder(path("home"), "p", false) }, 7),
    rework: (...said: string[]) => reworkTicket({ tracker, box, home: path("home"), url: path("remote.git"), live: new Recorder(path("home"), "p", false) }, { ticket: 7, pull: { id: "1", text: "https://github.com/me/app/pull/1" }, branch: pulls[0]!.head, said, until: "2026-12-28T20:00:00Z" }),
    calls: (): Call[] => (existsSync(path("calls")) ? readFileSync(path("calls"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Call) : []),
    reviews: () => (existsSync(path("calls.reviews")) ? readFileSync(path("calls.reviews"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Call) : []),
    codex: () => (existsSync(path("codex.calls")) ? readFileSync(path("codex.calls"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Call) : []),
    pushed: () => remote("for-each-ref", "--format=%(refname:short)", "refs/heads/ticket").split("\n").filter(Boolean),
  };
}
