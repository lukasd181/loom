// The whole command on the tryout project, with stand-ins for the programs docker, gh and claude.
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const root = realpathSync(mkdtempSync(join(tmpdir(), "loom-cli-")));
after(() => rmSync(root, { recursive: true, force: true }));
const p = (...x: string[]) => join(root, ...x);

const SPLIT = `import { dollars } from "./money.ts";
const [bill, people] = process.argv.slice(2).map(Number) as [number, number];
const cents = Math.round(bill * 100);
if (!(cents > 0) || !Number.isInteger(people) || people < 1) { console.error("Give a bill above 0 and a whole number of people."); process.exit(1); }
for (let i = 0; i < people; i++) console.log(dollars(Math.floor(cents / people) + (i < cents % people ? 1 : 0)));
`;
const SPLIT_TEST = `import assert from "node:assert/strict"; import { execFileSync } from "node:child_process"; import { test } from "node:test";
test("splits", () => assert.equal(execFileSync(process.execPath, ["src/split.ts", "10", "2"], { encoding: "utf8" }), "$5.00\\n$5.00\\n"));
`;

test("loom run builds the ready ticket of the tryout project", () => {
  const { NODE_TEST_CONTEXT: _, ...rest } = process.env;
  const env = {
    ...rest, HOME: p("home"), PATH: `${join(import.meta.dirname, "stand-ins")}:${process.env.PATH}`, PLAN: p("plan"), CALLS: p("calls"), GITHUB: p("github"),
    npm_config_cache: rest.npm_config_cache ?? join(tmpdir(), "loom-npm-cache"),
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${p("remote.git")}.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/me/app.git",
  };
  delete (env as NodeJS.ProcessEnv).CLAUDE_CODE_OAUTH_TOKEN;
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" });
  cpSync(join(ROOT, "examples", "tryout"), p("app"), { recursive: true });
  renameSync(p("app", "gitignore"), p("app", ".gitignore"));
  git("init", "-q", "-b", "develop", p("app")); git("-C", p("app"), "add", "-A"); git("-C", p("app"), "commit", "-q", "-m", "start");
  git("clone", "-q", "--bare", p("app"), p("remote.git"));
  const issue = (number: number, labels: string[], more = {}) => ({ number, title: "Split a bill", body: "Split it.", state: "open", html_url: "", labels: labels.map((name) => ({ name })), said: [], comments: [], ...more });
  git("-C", p("remote.git"), "branch", "main", "develop");
  writeFileSync(p("github"), JSON.stringify({ made: ["app"], labels: [], pulls: [], issues: [
    issue(1, ["bug", "ready"], { comments: [
      { body: "owner note", author_association: "OWNER", user: { login: "me" } },
      { body: "stranger note", author_association: "NONE", user: { login: "x" } },
      { body: "loom note <!-- automatic -->", author_association: "OWNER", user: { login: "me" } },
    ] }),
    issue(3, ["idea"]),
  ] }));
  writeFileSync(p("plan"), JSON.stringify([{ write: { "src/split.ts": SPLIT, "test/split.test.ts": SPLIT_TEST } }]));
  const loom = (...a: string[]) => { const r = spawnSync(process.execPath, [join(ROOT, "bin", "loom"), ...a, "--docker", "--repo", "me/app"], { env, encoding: "utf8" }); return { code: r.status, text: r.stdout + r.stderr }; };

  const early = loom("run", "--here");
  assert.equal(early.code, 1);
  assert.match(early.text, /not signed in for loom[\s\S]*setup-token/);

  mkdirSync(p("home", ".loom"), { recursive: true });
  writeFileSync(p("home", ".loom", "env"), "CLAUDE_CODE_OAUTH_TOKEN=abc\n", { mode: 0o644 });
  chmodSync(p("home", ".loom", "env"), 0o644);
  assert.match(loom("run", "--here").text, /chmod 600/);
  chmodSync(p("home", ".loom", "env"), 0o600);
  assert.equal(loom("doctor").code, 0);

  const done = loom("run", "--here");
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, /#1  building with Claude Code[\s\S]*#1  merged: https/);
  const db = JSON.parse(readFileSync(p("github"), "utf8")) as { pulls: { base: string; body: string }[]; issues: { labels: { name: string }[] }[] };
  assert.deepEqual(db.pulls.map((x) => x.base), ["develop", "main"]);
  assert.match(db.pulls[0]!.body, /Passed: npm run check/);
  assert.deepEqual(db.issues.map((i) => i.labels.map((l) => l.name)), [["bug"], ["idea"]]);
  const calls = readFileSync(p("calls"), "utf8").trim().split("\n");
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.includes("owner note") && !calls[0]!.includes("stranger note") && !calls[0]!.includes("loom note"));
  assert.match(loom("run", "--here").text, /No tickets labeled "ready"/);
  assert.equal(loom("run", "x", "--here").code, 1);
});
