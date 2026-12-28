import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claude } from "../src/agents/claude.ts";
import { dockerArgs } from "../src/box.ts";
import { readConfig } from "../src/config.ts";
import { waitsFor } from "../src/github.ts";
import { quiet, readReport } from "../src/pipeline.ts";
import { Stop } from "../src/system.ts";

test("a container gets two folders, no extra powers, and never a secret's value", () => {
  process.env.SOME_TOKEN = "the-value";
  const args = dockerArgs({ work: "/a", out: "/b", argv: ["claude", "-p"], secrets: ["SOME_TOKEN"], timeoutMs: 1 }, "n", "501:20");
  assert.deepEqual(args.filter((_, i) => args[i - 1] === "--volume"), ["/a:/work", "/b:/loom"]);
  assert.ok(args.includes("--rm") && args.join(" ").includes("--cap-drop ALL --security-opt no-new-privileges"));
  assert.ok(args.includes("SOME_TOKEN") && !args.join(" ").includes("the-value"));
  assert.ok(!args.some((a) => /docker\.sock|--privileged|--network/.test(a)));
  assert.deepEqual(args.slice(-3), ["loom-box:1", "claude", "-p"]);
});

test("settings: a project can add protected files but not remove them", () => {
  const c = readConfig('{"protected":["secret.txt"],"limits":{"fixRounds":1}}');
  assert.ok(c.protected.includes("acceptance/") && c.protected.includes("secret.txt"));
  assert.equal(c.limits.fixRounds, 1);
  assert.equal(c.limits.usdPerDay, 30);
  for (const bad of ["{", '{"chekcs":[]}', '{"checks":[]}', '{"test":"npm test"}', '{"limits":{"usdPerDay":0}}', '{"limits":{"usd":1}}']) assert.throws(() => readConfig(bad), Stop, bad);
});

test("reads which tickets a ticket waits for", () => {
  assert.deepEqual(waitsFor("**Waits for:** #4 Create an event, #12\n\nSee #99"), [4, 12]);
  assert.deepEqual(waitsFor("- Waits for #3"), [3]);
  assert.deepEqual(waitsFor("Nothing waits for #5 here"), []);
});

test("reads a report, and nothing that only looks like one", () => {
  assert.deepEqual(readReport('{"status":"done","summary":" ok ","notChecked":["a",1]}'), { status: "done", summary: "ok", reply: "", question: "", notChecked: ["a"] });
  for (const bad of [null, "", "done", '{"status":"perfect"}', "null"]) assert.equal(readReport(bad), null);
  assert.ok(!/@you|#12|<!--/.test(quiet("@you closes #12 <!-- loom -->")));
});

test("reads what Claude Code reports", () => {
  const read = (o: unknown, ok = true) => claude.read({ ok, out: `{"type":"system"}\n${JSON.stringify({ type: "result", total_cost_usd: 0, ...(o as object) })}\n`, err: "" });
  assert.deepEqual(read({ subtype: "success", total_cost_usd: 1.5, usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3 } }), { usage: { usd: 1.5, tokens: 6 }, answer: "" });
  assert.equal(read({ subtype: "error_max_budget_usd", is_error: true }).failure?.kind, "budget");
  assert.equal(read({ is_error: true, result: "Not logged in" }, false).failure?.kind, "login");
  assert.equal(claude.read({ ok: false, out: "", err: "claude: not found" }).failure?.kind, "other");
});

test("the tryout project: its checks pass, its ticket fails now, and a right answer passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "loom-tryout-test-"));
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const node = (...a: string[]) => { try { execFileSync(process.execPath, a, { cwd: dir, env, stdio: "pipe" }); return true; } catch { return false; } };
  try {
    cpSync(join(import.meta.dirname, "..", "examples", "tryout"), dir, { recursive: true });
    assert.ok(node("--test", "test/money.test.ts"));
    assert.ok(!node("--test", "acceptance/1.test.ts"));
    writeFileSync(join(dir, "src/split.ts"), `import { dollars } from "./money.ts";
const [bill, people] = process.argv.slice(2).map(Number);
const cents = Math.round(bill! * 100);
if (!(cents > 0) || !Number.isInteger(people) || people! < 1) { console.error("Give a bill above 0 and a whole number of people."); process.exit(1); }
for (let i = 0; i < people!; i++) console.log(dollars(Math.floor(cents / people!) + (i < cents % people! ? 1 : 0)));
`);
    assert.ok(node("--test", "acceptance/1.test.ts"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
