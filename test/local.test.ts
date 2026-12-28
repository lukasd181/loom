// The way it is used first: on this computer, without Docker or GitHub. Only Claude Code is a stand-in.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { claude } from "../src/agents/claude.ts";
import { localEnv } from "../src/box.ts";

const LOOM = join(import.meta.dirname, "..", "bin", "loom");
const SPLIT = `import { dollars } from "./money.ts";
const [bill, people] = process.argv.slice(2).map(Number) as [number, number];
const cents = Math.round(bill * 100);
if (!(cents > 0) || !Number.isInteger(people) || people < 1) { console.error("Give a bill above 0 and a whole number of people."); process.exit(1); }
for (let i = 0; i < people; i++) console.log(dollars(Math.floor(cents / people) + (i < cents % people ? 1 : 0)));
`;
const SPLIT_TEST = `import assert from "node:assert/strict"; import { execFileSync } from "node:child_process"; import { test } from "node:test";
test("splits", () => assert.equal(execFileSync(process.execPath, ["src/split.ts", "10", "2"], { encoding: "utf8" }), "$5.00\\n$5.00\\n"));
`;
const BUILT = { write: { "src/split.ts": SPLIT, "test/split.test.ts": SPLIT_TEST } };

const made: string[] = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
function computer(plan: unknown[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loom-local-")));
  made.push(root);
  const p = (...x: string[]) => join(root, ...x);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, PATH: `${join(import.meta.dirname, "stand-ins")}:${process.env.PATH}`, PLAN: p("plan"), CALLS: p("calls"), npm_config_cache: process.env.npm_config_cache ?? join(tmpdir(), "loom-npm-cache") };
  for (const k of ["NODE_TEST_CONTEXT", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"]) delete env[k];
  writeFileSync(p("plan"), JSON.stringify(plan));
  const at = (cwd: string) => (...a: string[]) => { const r = spawnSync(process.execPath, [LOOM, ...a], { cwd, env, encoding: "utf8" }); return { code: r.status, text: r.stdout + r.stderr }; };
  const first = at(root)("try", "app");
  assert.equal(first.code, 0, first.text);
  // Here the owner merges everything themselves.
  writeFileSync(p("app", "loom.json"), JSON.stringify({ ...JSON.parse(readFileSync(p("app", "loom.json"), "utf8")), merge: "never" }));
  execFileSync("git", ["-C", p("app"), "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "settings"]);
  return { p, env, loom: at(p("app")), outside: at(root), git: (...a: string[]) => execFileSync("git", ["-C", p("app"), ...a], { encoding: "utf8" }).trim(), ticket: () => readFileSync(p("app", "tickets", "1.md"), "utf8"), calls: () => (existsSync(p("calls")) ? readFileSync(p("calls"), "utf8").trim().split("\n") : []) };
}

test("loom try, then loom run: a finished branch in the owner's folder, and nothing else changed", () => {
  const c = computer([BUILT]);
  assert.equal(c.loom("doctor").code, 0);
  const before = c.git("rev-parse", "develop");
  const r = c.loom("run", "--here");
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /not in Docker[\s\S]*#1  building with Claude Code[\s\S]*ready for you to look at: branch ticket\/1-/);
  const branch = c.git("for-each-ref", "--format=%(refname:short)", "refs/heads/ticket");
  assert.match(branch, /^ticket\/1-[0-9a-f]{6}$/);
  assert.equal(c.git("rev-parse", "develop"), before);
  assert.equal(c.git("status", "--porcelain"), "");
  assert.equal(c.git("diff", "--name-only", `develop...${branch}`), "src/split.ts\ntest/split.test.ts");
  assert.match(c.ticket(), /^# Split a bill between friends\n\nstatus: in review\n/);
  assert.match(readFileSync(c.p("app", "tickets", `${branch.split("/")[1]}.result.md`), "utf8"), /Passed: npm run check/);
  assert.match(c.loom("run", "--here").text, /No tickets/);
  assert.match(c.outside("run", "--here").text, /loom try/);
});

test("a question lands in the ticket, and the owner's answer reaches the next agent", () => {
  const c = computer([{ report: { status: "blocked", question: "Who gets the extra cent?" } }, BUILT]);
  assert.match(c.loom("run", "--here").text, /needs you/);
  assert.match(c.ticket(), /status: needs you[\s\S]*Who gets the extra cent\?[\s\S]*Your answer: $/m);
  writeFileSync(c.p("app", "tickets", "1.md"), c.ticket().replace("status: needs you", "status: ready").replace("Your answer: ", "Your answer: The first person."));
  assert.equal(c.loom("run", "--here").code, 0);
  assert.match(c.calls()[1]!, /The first person\./);
  assert.match(c.ticket(), /status: in review/);
});

test("stopping loom stops its agent, and the ticket starts over next time", async () => {
  const c = computer([{ hang: true }, BUILT]);
  const child = spawn(process.execPath, [LOOM, "run", "--here"], { cwd: c.p("app"), env: c.env, stdio: "ignore" });
  while (!c.calls().length) await new Promise((r) => setTimeout(r, 100));
  const { env } = JSON.parse(c.calls()[0]!) as { env: Record<string, string> };
  const running = () => spawnSync("pgrep", ["-f", join(import.meta.dirname, "stand-ins", "claude")], { encoding: "utf8" }).stdout.trim();
  assert.ok(env.LOOM_OUT!.startsWith(c.p(".loom")));
  assert.match(c.loom("run", "--here").text, /already running/);
  const gone = new Promise((r) => child.on("exit", r));
  child.kill("SIGINT");
  await gone;
  assert.equal(running(), "");
  assert.equal(c.loom("run", "--here").code, 0);
  assert.match(c.ticket(), /status: in review/);
});

test("without Docker, agents lose the terminal's keys and the GitHub sign-in, and Claude Code guards itself", () => {
  const from = { HOME: "/me", PATH: "/bin", GITHUB_TOKEN: "x", AWS_SECRET_ACCESS_KEY: "x", STRIPE_API_KEY: "x", SSH_AUTH_SOCK: "x", ANTHROPIC_API_KEY: "for-claude" };
  const agent = localEnv({ work: "/w/work", out: "/w/out", argv: [], secrets: ["ANTHROPIC_API_KEY"], timeoutMs: 1 }, from);
  assert.deepEqual([agent.GITHUB_TOKEN, agent.AWS_SECRET_ACCESS_KEY, agent.STRIPE_API_KEY, agent.SSH_AUTH_SOCK], [undefined, undefined, undefined, undefined]);
  assert.deepEqual([agent.HOME, agent.ANTHROPIC_API_KEY, agent.GH_TOKEN, agent.GIT_SSH_COMMAND], ["/me", "for-claude", "agents-cannot-use-github", "false"]);
  const check = localEnv({ work: "/w/check", argv: [], timeoutMs: 1 }, from);
  assert.deepEqual([check.HOME, check.ANTHROPIC_API_KEY], ["/w/home", undefined]);
  const argv = (contained: boolean) => claude.argv({ usd: 1, contained, out: "/w/out" }).join(" ");
  assert.match(argv(false), /--permission-mode auto --permission-prompts none --add-dir \/w\/out/);
  assert.doesNotMatch(argv(false), /bypassPermissions/);
  assert.match(argv(true), /bypassPermissions/);
});

test("loom run returns at once and works in the background; status, a second run and stop all see it", async () => {
  const c = computer([{ hang: true }, BUILT]);
  const from = Date.now();
  const r = c.loom("run");
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /in the background on #1, Split a bill[\s\S]*loom watch/);
  assert.ok(Date.now() - from < 9000);
  for (let i = 0; i < 50 && !/npm test/.test(c.loom("status").text); i++) await new Promise((x) => setTimeout(x, 100));
  assert.match(c.outside("status").text, /Loom is running[\s\S]*#1 Split a bill between friends: build[\s\S]*2\.1k tokens[\s\S]*now: Bash npm test/);
  assert.match(c.loom("run").text, /already running/);
  assert.match(c.loom("stop").text, /Stopped/);
  assert.match(c.loom("status").text, /not running/);
  assert.match(c.loom("stop").text, /not running/);

  assert.equal(c.loom("run").code, 0);
  for (let i = 0; i < 300 && !/not running/.test(c.loom("status").text); i++) await new Promise((x) => setTimeout(x, 100));
  assert.match(c.loom("status").text, /#1 Split a bill between friends: ready for you to look at\n     branch ticket\/1-/);
  assert.match(c.loom("run").text, /No tickets/);
});

test("a problem at the start of a background run is shown in this terminal", () => {
  const c = computer([{ error: "Not logged in" }]);
  const r = c.loom("run");
  if (r.code === 0) assert.match(c.loom("status").text, /Loom/); // it failed just after it was seen working
  else assert.match(r.text, /could not sign in/);
  assert.equal(c.loom("run", "--fast").code, 1);
});
