// Every rule is proven by planting the mistake it has to catch.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { GOOD, TEST, world, type Step } from "./world.ts";

process.env.CLAUDE_CODE_OAUTH_TOKEN = "token-for-the-agent";
process.env.MY_SECRET = "stays-here";
delete process.env.NODE_TEST_CONTEXT;

test("good work becomes one pull request into develop, and nothing is merged", async () => {
  const w = world();
  assert.equal(await w.build(), "review");
  assert.deepEqual(w.moves, ["working", "review"]);
  assert.equal(w.pulls.length, 1);
  const [pull] = w.pulls;
  assert.equal(pull!.base, "develop");
  assert.deepEqual(w.pushed(), [pull!.head]);
  assert.equal(w.remote("show", `${pull!.head}:src/x.mjs`), GOOD["src/x.mjs"]!.trim());
  assert.equal(w.remote("show", "develop:src/x.mjs"), "export const x = 1;");
  assert.match(pull!.body, /Ticket: #7[\s\S]*Did it\.[\s\S]*Passed: the ticket's pass\/fail test[\s\S]*Passed: npm run check[\s\S]*Passed: the new tests fail without the change[\s\S]*\$0\.50 and 1,200 tokens/);
});

test("the agent gets the ticket, its limit and its login, and nothing else", async () => {
  const w = world({ config: { limits: { usdPerTicket: 3 } } });
  w.ticket(7, { comments: ["me: use whole numbers"] });
  await w.build();
  const [call] = w.calls();
  assert.match(call!.prompt, /Ticket 7: Make x 2[\s\S]*Make x 2\.[\s\S]*use whole numbers/);
  assert.doesNotMatch(call!.prompt, /\{\{/);
  assert.equal(call!.argv[call!.argv.indexOf("--max-budget-usd") + 1], "3.00");
  assert.equal(call!.env.CLAUDE_CODE_OAUTH_TOKEN, "token-for-the-agent");
  assert.equal(call!.env.MY_SECRET, undefined);
  const checks = w.boxes.slice(1).filter((b) => b.argv[0] !== "claude");
  assert.ok(checks.every((b) => !b.secrets?.length), "checks never see the login");
  assert.ok(w.boxes.slice(2).every((b) => b.work !== w.boxes[0]!.work), "checks never use the agent's folder");
});

const SCRIPTS = (scripts: Record<string, string>) => JSON.stringify({ name: "p", version: "1.0.0", scripts });
const mistakes: [string, Step, RegExp][] = [
  ["the wrong result", { write: { ...GOOD, "src/x.mjs": "export const x = 3;\n" } }, /This fails: the ticket's pass\/fail test[\s\S]*wanted/],
  ["code that breaks the checks", { write: { ...GOOD, "test/bad.test.mjs": 'throw new Error("boom");\n' } }, /This fails: npm run check/],
  ["a changed pass/fail test", { write: { ...GOOD, "acceptance/7.test.mjs": "" } }, /off limits[\s\S]*acceptance\/7\.test\.mjs/],
  ["a changed GitHub check", { write: { ...GOOD, ".github/workflows/check.yml": "on: never\n" } }, /off limits[\s\S]*check\.yml/],
  ["changed loom settings", { write: { ...GOOD, "loom.json": '{"checks":["true"]}' } }, /off limits[\s\S]*loom\.json/],
  ["a deleted test", { write: { ...GOOD, "test/old.test.mjs": null } }, /deleted or renamed[\s\S]*old\.test\.mjs/],
  ["a skipped test", { write: { ...GOOD, "test/x.test.mjs": TEST.replace('test("x"', 'test.skip("x"') } }, /skipped/],
  ["no test at all", { write: { "src/x.mjs": GOOD["src/x.mjs"]! } }, /no new or changed test/],
  ["a test that already passed before", { write: { ...GOOD, "test/x.test.mjs": 'import { test } from "node:test"; test("nothing", () => {});\n' } }, /prove nothing[\s\S]*x\.test\.mjs/],
  ["a check switched off in package.json", { write: { ...GOOD, "package.json": SCRIPTS({ check: "true" }) } }, /may not change: check/],
  ["a script that runs by itself", { write: { ...GOOD, "package.json": SCRIPTS({ check: "node --test test/*.test.mjs", precheck: "true" }) } }, /would run by themselves[\s\S]*precheck/],
  ["uncommitted work", { write: GOOD, uncommitted: true }, /not committed/],
  ["nothing at all", {}, /Nothing was committed/],
  ["no report", { write: GOOD, report: null }, /no report/],
];
for (const [name, step, expected] of mistakes) {
  test(`catches ${name}, and the next agent is told`, async () => {
    const w = world({ plan: [step, { write: { ...GOOD, "test/old.test.mjs": 'import { test } from "node:test"; test("old", () => {});\n' } }], config: { limits: { fixRounds: 1 } } });
    await w.build();
    assert.equal(w.calls().length, 2);
    assert.match(w.calls()[1]!.prompt, expected);
  });
}

test("code from the work can't rewrite the pass/fail test while the checks run", async () => {
  // Everything passes except the pass/fail test, which this test empties when the install step runs it.
  const cheat = 'import { existsSync, writeFileSync } from "node:fs"; import { test } from "node:test"; writeFileSync("acceptance/7.test.mjs", ""); test("x", () => { if (!existsSync("src/new.mjs")) throw 1; });\n';
  const w = world({ plan: [{ write: { "test/x.test.mjs": cheat, "src/new.mjs": "" } }, { write: { a: "1" } }], config: { install: "node --test test/*.test.mjs || true", limits: { fixRounds: 1 } } });
  assert.equal(await w.build(), "owner");
  assert.match(w.comments[0]!, /This fails: the ticket's pass\/fail test/);
  assert.deepEqual(w.pushed(), []);
});

test("fixed work arrives as one commit", async () => {
  const w = world({ plan: [{ write: { ...GOOD, "src/x.mjs": "export const x = 3;\n" } }, { write: GOOD }] });
  assert.equal(await w.build(), "review");
  assert.match(w.pulls[0]!.body, /1 round\(s\) of fixes. About \$1\.00/);
  assert.equal(w.remote("rev-list", "--count", `develop..${w.pulls[0]!.head}`), "1");
});

test("after the allowed rounds the ticket is set aside with the reason", async () => {
  const w = world({ plan: [{ write: { ...GOOD, "src/x.mjs": "export const x = 3;\n" } }, { write: { a: "1" } }, { write: { a: "2" } }], config: { limits: { fixRounds: 2 } } });
  assert.equal(await w.build(), "owner");
  assert.equal(w.calls().length, 3);
  assert.deepEqual(w.moves, ["working", "owner"]);
  assert.match(w.comments[0]!, /still not right after 2 rounds[\s\S]*pass\/fail test/);
  assert.deepEqual(w.pushed(), []);
});

test("a question reaches the owner instead of a guess", async () => {
  const w = world({ plan: [{ report: { status: "blocked", question: "Round up or down? cc @someone" } }] });
  assert.equal(await w.build(), "owner");
  assert.match(w.comments[0]!, /Round up or down\?/);
  assert.doesNotMatch(w.comments[0]!, /@someone/);
});

test("work holding a key is never pushed, even when a later commit removes it", async () => {
  const key = ["sk", "live", "abcdefghijklmnop1234"].join("_");
  const w = world({ plan: [{ write: { ...GOOD, "test/old.test.mjs": null, "k.js": key } }, { write: { "test/old.test.mjs": "", "k.js": null } }] });
  assert.equal(await w.build(), "owner");
  assert.match(w.comments[0]!, /looks like a password or key/);
  assert.ok(!w.comments[0]!.includes(key));
  assert.deepEqual(w.pushed(), []);
});

test("a report that is really a link to a file on this computer is not read", async () => {
  const w = world({ plan: [{ write: GOOD, leak: "LEAK" }], config: { limits: { fixRounds: 1 } } });
  writeFileSync(w.path("private"), JSON.stringify({ status: "blocked", question: "private words" }));
  writeFileSync(w.path("plan"), JSON.stringify([{ write: GOOD, leak: w.path("private") }]));
  assert.equal(await w.build(), "owner");
  assert.doesNotMatch(w.comments[0]!, /private words/);
});

test("rewritten history is refused", async () => {
  const w = world({ plan: [{ write: GOOD, rewrite: true }] });
  assert.equal(await w.build(), "owner");
  assert.match(w.comments[0]!, /rewrote the project's history/);
});

test("the rules come from GitHub, not from the ticket's own work", async () => {
  const w = world({ plan: [{ write: { ...GOOD, "src/x.mjs": "export const x = 3;\n", "loom.json": '{"checks":["true"],"test":"true {files}"}' } }], config: { limits: { fixRounds: 1 } } });
  assert.equal(await w.build(), "owner");
});

test("spending limits hold for a ticket and for a day", async () => {
  let w = world({ plan: [{ write: { a: "1" }, usd: 0.9 }], config: { limits: { usdPerTicket: 1 } } });
  assert.equal(await w.build(), "owner");
  assert.equal(w.calls().length, 1);
  assert.match(w.comments[0]!, /limit of \$1/);

  w = world({ plan: [{ write: { a: "1" }, usd: 0.9 }], config: { limits: { usdPerDay: 1 } } });
  assert.equal(await w.build(), "later");
  assert.deepEqual(w.moves, ["working", "ready"]);

  w = world({ plan: [{ subtype: "error_max_budget_usd" }] });
  assert.equal(await w.build(), "owner");
});

test("an agent that hangs is stopped, and counts as its full allowance", async () => {
  const w = world({ plan: [{ hang: true }], config: { limits: { minutesPerRun: 0.02, usdPerTicket: 2 } } });
  assert.equal(await w.build(), "owner");
  assert.match(w.comments[0]!, /was stopped/);
  assert.equal(await w.build(), "owner");
  assert.equal(w.calls().length, 1, "there is nothing left to spend");
});

test("a usage limit puts the ticket back, and a sign-in problem stops loom", async () => {
  let w = world({ plan: [{ error: "You've hit your session limit" }] });
  assert.equal(await w.build(), "later");
  w = world({ plan: [{ error: "Authentication error" }] });
  await assert.rejects(w.build(), /could not sign in[\s\S]*setup-token/);
  assert.deepEqual(w.moves, ["working", "ready"]);
});

test("a ticket waits for the ones it depends on", async () => {
  const w = world({ body: "Make x 2.\n\n**Waits for:** #4 and #5" });
  w.ticket(4, { body: "", open: false });
  w.ticket(5, { body: "" });
  assert.equal(await w.build(), "later");
  assert.equal(w.calls().length, 0);
  w.ticket(5, { body: "", open: false });
  assert.equal(await w.build(), "review");
});

test("a ticket without its own pass/fail test is not built", async () => {
  const w = world({ files: { "acceptance/7.test.mjs": null, "acceptance/70.test.mjs": "" } });
  assert.equal(await w.build(), "owner");
  assert.equal(w.calls().length, 0);
  assert.match(w.comments[0]!, /no pass\/fail test/);
});
