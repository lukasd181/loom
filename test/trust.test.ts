// What lets loom merge by itself, and what has to stop it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { codex } from "../src/agents/codex.ts";
import { Numbers, summary } from "../src/numbers.ts";
import { risks, type Work } from "../src/risk.ts";
import { readReview } from "../src/review.ts";
import { backAt, change, Crew } from "../src/team.ts";
import { GOOD, TEST, world } from "./world.ts";

process.env.CLAUDE_CODE_OAUTH_TOKEN = "t";
const safe = { merge: "safe" };
const BUG = { where: "src/x.mjs:1", problem: "it breaks", fix: "mend it", must: true };

test("safe work is reviewed by a fresh agent and merged into develop", async () => {
  const w = world({ config: safe });
  assert.equal(await w.build(), "merged");
  assert.equal(w.remote("show", "develop:src/x.mjs"), "export const x = 2;");
  assert.deepEqual(w.closed, [7]);
  const [r] = w.reviews();
  assert.match(r!.prompt, /Make x 2\.[\s\S]*\+export const x = 2;/);
  assert.ok(r!.argv.includes("--tools") && r!.argv.includes("opus"), "the reviewer can only read, and is the strongest model");
  assert.match(w.pulls[0]!.body, /Review by Claude Code[\s\S]*It does what the ticket asks/);
});

test("what the reviewer finds goes back to the builder, and matters of taste don't", async () => {
  const w = world({ config: safe, plan: [{ write: GOOD }, { write: { "src/x.mjs": "export const x = 1 + 1;\n" } }], reviews: [{ findings: [BUG] }, { findings: [{ ...BUG, must: false, problem: "name it better @you" }] }] });
  assert.equal(await w.build(), "merged");
  assert.match(w.calls()[1]!.prompt, /The reviewer found this in src\/x\.mjs:1:\nit breaks\n\nWhat to do: mend it/);
  assert.match(w.pulls[0]!.body, /name it better @\u200byou/);
});

test("work waits for the owner when the reviewer says so, can't be used, or still finds something", async () => {
  for (const [reviews, why] of [
    [[{ hold: "It changes what a user pays." }], /wants you to decide: It changes what a user pays/],
    [[{ error: "Something broke" }], /nobody could review it/],
    [[{ findings: [BUG] }], /still finds something wrong/],
  ] as const) {
    const w = world({ config: { ...safe, limits: { fixRounds: 1 } }, plan: [{ write: GOOD }, { write: { a: "1" } }], reviews: [...reviews] });
    assert.equal(await w.build(), "review");
    assert.match(w.pulls[0]!.body, why);
    assert.equal(w.remote("show", "develop:src/x.mjs"), "export const x = 1;");
  }
});

test("risky work waits even when the reviewer is happy", async () => {
  const w = world({ config: safe, plan: [{ write: { ...GOOD, "src/login.mjs": "export const ok = true;\n" } }] });
  assert.equal(await w.build(), "review");
  assert.match(w.pulls[0]!.body, /Waits for a decision:\*\* logins or access/);
});

test("nothing is merged into main, whatever loom.json says", async () => {
  const w = world({ config: { ...safe, base: "main" } });
  w.remote("branch", "main", "develop");
  assert.equal(await w.build(), "review");
});

test("when GitHub fails after the pull request is there, the ticket is not built again", async () => {
  const w = world({ config: safe, offline: true });
  assert.equal(await w.build(), "review");
  assert.deepEqual(w.moves, ["working", "review"]);
});

test("when develop breaks after a merge, the merge is undone", async () => {
  // Fine alone, but someone else's test on develop wants something different by then.
  const w = world({ config: safe, meanwhile: { "test/other.test.mjs": TEST.replace("assert.equal(x, 2)", "assert.notEqual(x, 2)") } });
  assert.equal(await w.build(), "owner");
  assert.match(w.comments[0]!, /develop broke when it was merged, so the merge was undone/);
  assert.equal(w.remote("show", "develop:src/x.mjs"), "export const x = 1;");
  assert.ok(w.remote("show", "develop:test/other.test.mjs"), "the other work stays");
});

test("a second company reviews, and takes over when the first is at its limit", async () => {
  let w = world({ config: safe, codex: [{}] });
  assert.equal(await w.build(), "merged");
  assert.equal(w.reviews().length, 0);
  assert.match(w.codex()[0]!.prompt, /^You review the work/);
  assert.ok(w.codex()[0]!.argv.includes("read-only"));

  w = world({ config: safe, plan: [{ write: { "src/half.mjs": "" }, uncommitted: true, error: "You've hit your session limit · resets 3pm" }], codex: [{ write: GOOD }, {}] });
  w.put({}); // Claude stops in the middle, Codex finishes and Claude can't review, so Codex does in a fresh session
  assert.equal(await w.build(), "merged");
  assert.match(w.codex()[0]!.prompt, /was cut off in the middle/);
  assert.match(w.codex()[0]!.prompt, /don't use git to commit/);
  assert.ok(new Crew(w.path("home")).limitedUntil("claude") > Date.now());
});

const made: string[] = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const home = (team?: unknown) => { const d = mkdtempSync(join(tmpdir(), "loom-team-")); made.push(d); if (team) writeFileSync(join(d, "team.json"), JSON.stringify(team)); return d; };

test("the team: who builds never reviews, the one with the most room builds, and the owner can change it", () => {
  const crew = new Crew(home({ tools: { claude: 20, codex: 100 }, choice: {} }));
  const who = (...a: Parameters<Crew["rank"]>) => crew.rank(...a)[0]!.agent.id;
  assert.equal(who("plan"), "codex");
  assert.equal(who("review", { wrote: "codex" }), "claude");
  change(crew, ["build", "claude"]); change(crew, ["review", "claude"]);
  assert.equal(who("build"), "claude");
  assert.equal(who("review", { wrote: "claude" }), "codex", "the owner's choice doesn't let a tool review itself");
  assert.throws(() => change(crew, ["build", "gemini"]), /not on your team/);
  change(crew, ["codex", "off"]);
  assert.throws(() => change(crew, ["claude", "off"]), /only one/);
  crew.limit("claude", "limit");
  assert.throws(() => crew.first("build"), /at its limit until about/);
  assert.equal(change(crew, ["codex"]), null);
});

test("reads when a limit is over", () => {
  const now = new Date(2026, 11, 28, 14, 0).getTime();
  const at = (m: string) => new Date(backAt(m, now)).toString().slice(4, 21);
  assert.equal(at("You've hit your session limit · resets 3pm (America/Los_Angeles)"), "Dec 28 2026 15:00");
  assert.equal(at("Try again at 1:30 PM."), "Dec 29 2026 13:30");
  assert.equal(at("Try again at Dec 30th, 2026 9:05 AM."), "Dec 30 2026 09:05");
  assert.equal(at("limit reached"), "Dec 28 2026 15:00");
});

test("each risk is seen in the changes, and ordinary code is not held", () => {
  const look = (path: string, line = "", more: Partial<Work> = {}, status = "M") => risks({ changes: [{ path, status }], lines: { [path]: [line] }, packages: [null, null], held: [], ...more });
  for (const [path, line, why] of [
    ["src/a.ts", "const userPassword = read();", "logins or access"], ["src/a.ts", "if (session_id) {}", "logins or access"], ["src/auth/index.ts", "", "logins or access"],
    ["src/a.ts", "await stripe.charge(total)", "money"], ["src/a.ts", "const unitPrice = 3;", "money"],
    ["src/a.tsx", '<input name="e-mail" />', "personal data"], ["src/a.ts", 'type: "email"', "personal data"],
    ["src/a.ts", 'db.run("DELETE FROM games")', "deleting data"], ["src/a.ts", "localStorage.clear()", "deleting data"], ["src/a.ts", "rmSync(dir)", "deleting data"],
    ["db/migrations/2.sql", "", "how data is stored"], ["package-lock.json", "", "a new or changed library"],
    ["vite.config.ts", "", "how the project is built or checked"], [".env", "", "how the project is built or checked"], ["test/a.test.ts", "", "a test that was there before has changed"],
  ] as const) assert.ok(look(path, line).includes(why), `${path}: ${line}`);
  for (const line of ['<div role="status">X wins!</div>', "const [squares, setSquares] = useState(Array(9).fill(null));", "sessionStorage.getItem(key)", ".truncate { overflow: hidden }", "const token = text[i];", "deleteCount--"]) assert.deepEqual(look("src/App.tsx", line), [], line);
  assert.deepEqual(look("src/a.test.ts", "password", {}, "A"), []);
  assert.deepEqual(look("src/App.tsx", "", { held: ["src/App.tsx"] }), ["it changes src/App.tsx, where you found a problem before"]);
  assert.deepEqual(look("package.json", "", { packages: ['{"dependencies":{}}', '{"dependencies":{"left-pad":"1"}}'] }), ["a new or changed library"]);
  assert.deepEqual(look("package.json", "", { packages: ['{"scripts":{}}', '{"scripts":{"x":"y"}}'] }), ["how the project is built or checked"]);
});

test("a problem the owner finds holds the same files next time, and the numbers add up", () => {
  const n = new Numbers(home());
  const ticket = (number: number, files: string[]) => n.add({ kind: "ticket", repo: "me/a", number, title: "t", how: "merged", by: "Codex", reviewer: "Claude Code", rounds: 1, tokens: 1, startedAt: 0, files });
  assert.ok(n.show("me/a"), "the first one is shown");
  n.add({ kind: "planned", repo: "me/a", numbers: [1, 2], ideaAt: Date.now() - 600_000, minutes: 4 });
  ticket(1, ["src/a.ts"]); ticket(2, ["src/b.ts"]);
  assert.ok(!n.show("me/a"));
  n.add({ kind: "bad", repo: "me/a", number: 1 });
  assert.deepEqual([n.held("me/a"), n.held("me/b")], [["src/a.ts"], []]);
  assert.match(summary(n.all()), /2 merged by loom[\s\S]*100%[\s\S]*10 min[\s\S]*2\.0 min for each[\s\S]*merged: 1/);
});

test("reads what Codex and the reviewer print", () => {
  const line = (o: unknown) => JSON.stringify(o);
  const good = [line({ type: "item.completed", item: { type: "agent_message", text: "hi" } }), line({ type: "turn.completed", usage: { input_tokens: 5, cached_input_tokens: 4, output_tokens: 1 } })].join("\n");
  assert.deepEqual(codex.read({ ok: true, out: good, err: "" }), { usage: { usd: 0, tokens: 6 }, answer: "hi" });
  const kind = (message: string) => codex.read({ ok: false, out: line({ type: "turn.failed", error: { message } }), err: "" }).failure?.kind;
  assert.deepEqual([kind("You've hit your usage limit. Try again at 3:45 PM."), kind("boom")], ["limit", "other"]);
  assert.equal(codex.read({ ok: false, out: "", err: "Error: Not logged in. Run `codex login`" }).failure?.kind, "login");
  assert.deepEqual(codex.events(line({ type: "item.started", item: { id: "a", type: "command_execution", command: "ls" } })), [{ kind: "tool", id: "a", name: "Bash", detail: "ls" }]);
  assert.equal(readReview('{"say":"ok"}'), null);
  assert.equal(readReview('{"say":"ok","findings":[{"problem":"p","must":"yes"}]}')!.findings[0]!.must, false);
});
