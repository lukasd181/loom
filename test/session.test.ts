// The conversation, from a weak idea to a built ticket, and a linked repo. docker, gh and claude are stand-ins.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { readPlan, readReply } from "../src/lead.ts";
import { repoName } from "../src/make.ts";

const LOOM = join(import.meta.dirname, "..", "bin", "loom");
const made: string[] = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function place(plan: unknown[], repo: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loom-talk-")));
  made.push(root);
  const p = (...x: string[]) => join(root, ...x);
  const { NODE_TEST_CONTEXT: _, ...rest } = process.env;
  const env: NodeJS.ProcessEnv = {
    ...rest, HOME: p("home"), PATH: `${join(import.meta.dirname, "stand-ins")}:${process.env.PATH}`, PLAN: p("plan"), CALLS: p("calls"), GITHUB: p("github"),
    npm_config_cache: rest.npm_config_cache ?? join(tmpdir(), "loom-npm-cache"),
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${p("remote.git")}.insteadOf`, GIT_CONFIG_VALUE_0: `https://github.com/${repo}.git`,
  };
  mkdirSync(p("home")); mkdirSync(p("here"));
  execFileSync("git", ["init", "-q", "--bare", p("remote.git")]);
  writeFileSync(p("plan"), JSON.stringify(plan));
  writeFileSync(p("github"), JSON.stringify({ labels: [], pulls: [], issues: [] }));
  const loom = (args: string[], says: string[], cwd = p("here")) => { const r = spawnSync(process.execPath, [LOOM, ...args], { cwd, env, input: says.map((s) => `${s}\n`).join(""), encoding: "utf8", timeout: 120_000 }); return r.stdout + r.stderr; };
  return {
    p, loom, env,
    calls: () => readFileSync(p("calls"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { argv: string[]; prompt: string }),
    git: (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8", env }).trim(),
    db: () => JSON.parse(readFileSync(p("github"), "utf8")) as { made?: string[]; pulls: { base: string; body: string; merged_at?: string }[]; issues: { title: string; body: string; state: string; labels: { name: string }[] }[] },
  };
}
const until = (what: () => boolean) => { for (let i = 0; i < 600 && !what(); i++) spawnSync("sleep", ["0.1"]); assert.ok(what(), "took too long"); };

const HELLO = (arg: string, out: string) => `import assert from "node:assert/strict"; import { spawnSync } from "node:child_process"; import { test } from "node:test";
test("${arg}", () => assert.equal(spawnSync(process.execPath, ["src/main.ts", "${arg}"], { encoding: "utf8" }).stdout.trim(), "${out}"));
`;
const MAIN = 'console.log(process.argv[2] === "bye" ? "Bye" : process.argv[2] === "hi" ? "Hi" : "greeter");\n';
const ticket = (title: string, waitsFor: number[] = []) => ({ title, why: "It is the point.", doneWhen: ["It prints the word"], notIncluded: ["colors"], askIf: [], waitsFor });
const ASK = { answer: { say: "That leaves a lot open.", questions: [{ ask: "Who uses it?", suggest: "You", why: "how it looks" }], stack: { use: "cli", name: "TypeScript on Node", why: "It only runs in your terminal.", others: [{ name: "Python", why: "no gain here" }] }, ready: false } };
const READY = { answer: { say: "Clear.", questions: [], stack: null, ready: true } };
const PLAN = { answer: "Here it is:\n" + JSON.stringify({ name: "Greeter!", outcome: "You get greeted.", decisions: ["For you"], assumptions: ["English"], tickets: [ticket("Say hi"), ticket("Say bye", [1])] }) };
const TESTS = { write: { "acceptance/1.test.ts": HELLO("hi", "Hi"), "acceptance/2.test.ts": HELLO("bye", "Bye"), "src/main.ts": "sneaky\n" }, report: { status: "done", summary: "ok", names: { 1: ["The word is Hi"] } } };
const BUILD = { write: { "src/main.ts": 'console.log(process.argv[2] === "hi" ? "Hi" : "greeter");\n', "test/hi.test.ts": HELLO("hi", "Hi") } };
const BUILD2 = { write: { "src/main.ts": MAIN, "test/bye.test.ts": HELLO("bye", "Bye") } };

test("a weak idea is questioned, gets a stack and a plan, and is built after a yes", () => {
  const w = place([ASK, READY, PLAN, TESTS, BUILD, BUILD2], "me/greeter");
  const said = w.loom([], ["build me a greeter", "yes", "1"]);
  assert.match(said, /That leaves a lot open[\s\S]*TypeScript on Node[\s\S]*Not Python[\s\S]*1\. Who uses it\?[\s\S]*→ You/, said);
  assert.match(said, /Plan: greeter[\s\S]*What loom assumed[\s\S]*Say hi[\s\S]*Say bye[\s\S]*after 1[\s\S]*private[\s\S]*Building in the background/, said);
  const [first, second] = w.calls();
  assert.match(first!.prompt, /OWNER: build me a greeter/);
  assert.match(second!.prompt, /1\. Who uses it\? \(suggested: You\)[\s\S]*OWNER: Yes to all suggestions\./);
  assert.deepEqual(first!.argv.slice(first!.argv.indexOf("--tools"), first!.argv.indexOf("--tools") + 2), ["--tools", "Read,Grep,Glob,WebSearch,WebFetch"]);

  assert.deepEqual(w.db().made, ["me/greeter", "--private"]);
  assert.match(w.db().issues[0]!.body, /Names the test looks for:[\s\S]*The word is Hi/);
  assert.match(w.db().issues[1]!.body, /^Waits for: #1$/m);
  const inRepo = (f: string) => w.git("-C", w.p("remote.git"), "show", `develop:${f}`);
  assert.match(inRepo("acceptance/2.test.ts"), /bye/);
  assert.match(inRepo("PLAN.md"), /You get greeted/);
  assert.doesNotMatch(inRepo("src/main.ts"), /sneaky/, "only the tests are taken from the agent that writes them");

  // Both tickets are safe, so loom merges them one after the other, and then proposes the release. Only the owner merges that.
  until(() => w.db().pulls.some((p) => p.base === "main"));
  w.loom(["stop"], []);
  assert.deepEqual(w.db().issues.map((i) => i.state), ["closed", "closed"]);
  assert.deepEqual(w.db().pulls.map((p) => p.base), ["develop", "develop", "main"]);
  assert.match(w.db().pulls[2]!.body, /- \[ \] Say hi \(#1\)\n- \[ \] Say bye \(#2\)/);
  assert.match(inRepo("src/main.ts"), /Bye/);
  assert.doesNotMatch(w.git("-C", w.p("remote.git"), "show", "main:src/main.ts"), /Hi/);
  assert.match(w.loom(["status"], []), /#2 Say bye: merged by loom[\s\S]*Ready for main/);
  assert.match(w.loom(["--repo", "me/greeter"], ["/numbers", "/bad 1", "/bad 9"]), /2 merged by loom[\s\S]*changes to these files wait for you: src\/main\.ts[\s\S]*one that loom merged/);
});

test("a repo can be linked: loom clones it, works out its checks, and adds tickets without touching main", () => {
  const w = place([READY, { answer: { name: "x", outcome: "Bye works.", decisions: [], assumptions: [], tickets: [ticket("Say bye")] } }, { write: { "acceptance/1.test.ts": HELLO("bye", "Bye") } }, { write: { "src/main.ts": MAIN, "test/bye.test.ts": HELLO("bye", "Bye") } }], "me/old");
  const src = w.p("src-old");
  execFileSync("cp", ["-r", join(import.meta.dirname, "..", "starters", "cli"), src]);
  rmSync(join(src, "loom.json"));
  w.git("init", "-q", "-b", "main", src); w.git("-C", src, "add", "-A"); w.git("-C", src, "commit", "-q", "-m", "old"); w.git("-C", src, "push", "-q", w.p("remote.git"), "main");
  w.git("-C", w.p("remote.git"), "symbolic-ref", "HEAD", "refs/heads/main");
  const main = w.git("-C", w.p("remote.git"), "rev-parse", "main");
  writeFileSync(w.p("github"), JSON.stringify({ ...w.db(), made: ["me/old"] }));

  const said = w.loom([], ["/link not a repo", "/link https://github.com/me/old", "add a bye", "start", "yes"]);
  assert.match(said, /is not a GitHub repo[\s\S]*Working on me\/old[\s\S]*checks: npm run typecheck, npm test[\s\S]*no loom\.json/, said);
  assert.match(said, /Ticket #1[\s\S]*Building in the background/, said);
  assert.ok(existsSync(w.p("here", "old", "package.json")), "the owner has a copy too");
  assert.equal(w.git("-C", w.p("remote.git"), "rev-parse", "main"), main);
  assert.match(w.git("-C", w.p("remote.git"), "show", "develop:loom.json"), /npm test/);
  until(() => w.db().pulls.some((p) => p.base === "main"));
  w.loom(["stop"], []);
  assert.equal(w.db().issues[0]!.state, "closed");
  assert.equal(w.git("-C", w.p("remote.git"), "rev-parse", "main"), main);
});

test("signing in shows a link and a code, a repo is picked from a list, and the plan made before goes into it", () => {
  const w = place([ASK, PLAN, TESTS, BUILD, BUILD2], "me/tic");
  const src = w.p("src");
  w.git("init", "-q", "-b", "main", src); writeFileSync(join(src, "README.md"), "mine\n"); w.git("-C", src, "add", "-A"); w.git("-C", src, "commit", "-q", "-m", "first"); w.git("-C", src, "push", "-q", w.p("remote.git"), "main");
  w.git("-C", w.p("remote.git"), "symbolic-ref", "HEAD", "refs/heads/main");
  const main = w.git("-C", w.p("remote.git"), "rev-parse", "main");
  writeFileSync(w.p("github"), JSON.stringify({ ...w.db(), made: ["old"], signedOut: true, private: true, list: [{ full_name: "me/tic", private: true, pushed_at: "2026-12-28T20:00:00Z" }] }));

  const said = w.loom([], ["build me a greeter", "/start", "/link", "1", "yes"]);
  assert.match(said, /https:\/\/github\.com\/login\/device[\s\S]*AB12-CD34[\s\S]*Signed in to GitHub as me[\s\S]*1 {2}me\/tic {2}private {2}2026-12-28[\s\S]*Working on me\/tic[\s\S]*no code yet[\s\S]*yes puts it in me\/tic/, said);
  assert.match(said, /Building in the background/, said);
  until(() => w.db().pulls.some((p) => p.base === "main"));
  w.loom(["stop"], []);
  const remote = (...a: string[]) => w.git("-C", w.p("remote.git"), ...a);
  assert.equal(remote("rev-parse", "main"), main, "main is the owner's");
  assert.equal(remote("show", "develop:README.md"), "mine");

  // Everything on GitHub is under the owner's name, and loom is not mentioned.
  assert.deepEqual([...new Set(remote("log", "--format=%an <%ae> %cn", "--all", "--not", "main").split("\n"))].sort(), ["Me Myself <7+me@users.noreply.github.com> Me Myself", "me <me@example.com> me"]);
  const { issues, pulls, labels } = w.db() as ReturnType<typeof w.db> & { labels: unknown };
  assert.doesNotMatch(JSON.stringify([issues, pulls, labels]) + remote("log", "--format=%B", "--all") + remote("for-each-ref"), /loom/i);
});

test("a private repo is only read after a yes, and the idea is kept", () => {
  const w = place([ASK, READY, PLAN, PLAN], "me/old");
  execFileSync("cp", ["-r", join(import.meta.dirname, "..", "starters", "cli"), w.p("src")]);
  w.git("init", "-q", "-b", "develop", w.p("src")); w.git("-C", w.p("src"), "add", "-A"); w.git("-C", w.p("src"), "commit", "-q", "-m", "old"); w.git("-C", w.p("src"), "push", "-q", w.p("remote.git"), "develop");
  w.git("-C", w.p("remote.git"), "symbolic-ref", "HEAD", "refs/heads/develop");
  writeFileSync(w.p("github"), JSON.stringify({ ...w.db(), made: ["old"], private: true }));
  const said = w.loom([], ["build me a greeter", "yes", "https://github.com/me/old", "n", "https://github.com/me/old", "y", "/logout", "y", "/exit"]);
  assert.match(said, /me\/old is private[\s\S]*Not linked[\s\S]*me\/old is private[\s\S]*Your idea is kept[\s\S]*Plan: greeter[\s\S]*as issues on me\/old[\s\S]*Signed out me/, said);
  assert.match(w.calls().at(-1)!.prompt, /build me a greeter[\s\S]*my existing project me\/old/);
  const later = w.loom([], ["/resume", "y"]);
  assert.match(later, /Not finished yet: "build me a greeter"[\s\S]*To go on with it: \/resume/);
});

test("without GitHub, everything stays in a folder", () => {
  const w = place([ASK, PLAN, TESTS, BUILD, BUILD2], "me/none");
  const said = w.loom([], ["build me a greeter", "/start", "2"]);
  assert.match(said, /Building in the background/, said);
  assert.equal(w.db().made, undefined);
  const status = (n: number) => readFileSync(w.p("here", "greeter", "tickets", `${n}.md`), "utf8").match(/^status: (.*)$/m)![1];
  until(() => status(2) === "done");
  w.loom(["stop"], []);
  assert.equal(status(1), "done");
  assert.match(readFileSync(w.p("here", "greeter", "src", "main.ts"), "utf8"), /Bye/, "the owner's folder has the finished work");
});

test("tests that prove nothing are not accepted, and nothing is left behind", () => {
  const w = place([ASK, PLAN, { write: { "acceptance/1.test.ts": HELLO("hi", "Greeter"), "acceptance/2.test.ts": "import './nope.ts';\n" } }, { report: null }], "me/greeter");
  const said = w.loom([], ["build me a greeter", "/start", "1", "/exit"]);
  assert.match(said, /still not right after 3 tries/, said);
  assert.match(w.calls().at(-1)!.prompt, /Fix every point[\s\S]*2\.test\.ts does not even start/);
  assert.equal(w.db().made, undefined);
  assert.ok(!existsSync(w.p("here", "greeter")));
});

test("a project loom can't start is said, not forced", () => {
  const w = place([{ answer: { ...ASK.answer, stack: { use: "other", name: "Next.js and PostgreSQL", why: "It needs logins.", others: [] } } }], "me/x");
  const said = w.loom([], ["build ticketmaster", "/start"]);
  assert.match(said, /can't set up a project like this by itself yet[\s\S]*can't set up/);
  assert.equal(w.calls().length, 1);
});

test("loom looks at GitHub before it answers, and plans an issue that is there already", () => {
  const w = place([ASK, PLAN, { write: { "acceptance/1.test.ts": HELLO("hi", "Hi"), "acceptance/2.test.ts": HELLO("bye", "Bye") } }, BUILD, BUILD2], "me/old");
  execFileSync("cp", ["-r", join(import.meta.dirname, "..", "starters", "cli"), w.p("src")]);
  w.git("init", "-q", "-b", "develop", w.p("src")); w.git("-C", w.p("src"), "add", "-A"); w.git("-C", w.p("src"), "commit", "-q", "-m", "old"); w.git("-C", w.p("src"), "push", "-q", w.p("remote.git"), "develop", "develop:main");
  w.git("-C", w.p("remote.git"), "symbolic-ref", "HEAD", "refs/heads/main");
  writeFileSync(w.p("github"), JSON.stringify({ ...w.db(), made: ["old"], issues: [{ number: 1, title: "Greet people", body: "In a friendly way.", state: "open", labels: [], said: [], comments: [], html_url: "", user: { login: "me" } }] }));
  const said = w.loom(["--repo", "me/old"], ["/github", "/issue 1", "/start", "yes"]);
  assert.match(said, /#1 Greet people \[no label\] by me[\s\S]*Tickets #2, #3/, said);
  assert.match(w.calls()[0]!.prompt, /What is on GitHub right now[\s\S]*#1 Greet people[\s\S]*Plan my issue #1: Greet people\n\nIn a friendly way\./);
  until(() => w.db().pulls.some((p) => p.base === "main"));
  w.loom(["stop"], []);
  assert.deepEqual(w.db().issues.map((i) => i.state), ["closed", "closed", "closed"], "the issue closes with its tickets");
});

const ASIDE = { answer: { say: "Through Claude Code on this computer.", questions: [], stack: null, ready: true, aside: true } };

test("an old idea is offered but never picked up by itself, and a question only gets an answer", () => {
  const w = place([ASK, READY, PLAN, ASIDE, ASIDE, { answer: { ...READY.answer, say: "Hm." } }], "me/x");
  assert.match(w.loom([], ["build me a greeter", "yes", "why two tickets?"]), /Plan: greeter[\s\S]*Through Claude Code on this computer\.[\s\S]*Your plan is still here/);

  const said = w.loom([], ["how did you connect to my claude?", "start", "and who are you?"]);
  assert.match(said, /Not finished yet: "build me a greeter"[\s\S]*Through Claude Code[\s\S]*Tell loom your idea first\. Or go on with an old one: \/resume/);
  assert.doesNotMatch(said, /Plan:|tickets/, "even when the tool says that everything is clear");
  assert.doesNotMatch(w.calls()[4]!.prompt, /greeter/, "the old idea is not even mentioned to the tool");

  const back = w.loom([], ["/resume 2"]);
  assert.match(back, /Back to: build me a greeter[\s\S]*Plan: greeter[\s\S]*Where should it go/);
});

test("several ideas are kept, and a conversation from an older loom too", () => {
  const w = place([ASK, ASK, READY], "me/x");
  mkdirSync(w.p("home", ".loom"), { recursive: true });
  writeFileSync(w.p("home", ".loom", "talk.json"), JSON.stringify({ turns: [{ who: "owner", text: "tic tac toe" }, { who: "loom", text: "Who plays?" }], stack: null }));
  assert.match(w.loom([], ["build me a greeter", "/new", "a bill splitter", "/resume", "2", "how did you connect to my claude?"]), /Not finished yet: "tic tac toe"[\s\S]*1 {2}build me a greeter\n +2 {2}tic tac toe[\s\S]*Back to: tic tac toe[\s\S]*Who plays\?/);
  assert.equal(w.calls().length, 3, "no plan out of the blue, even when the tool says that everything is clear");
  assert.match(w.loom([], []), /"tic tac toe" and 2 more/);
});

test("the team is shown, and a second tool can be added", () => {
  const w = place([ASK], "me/x");
  assert.match(w.loom([], ["/team", "/team build codex", "/team gemini"]), /Claude Code \$20 a month[\s\S]*Builds +Claude Code, sonnet[\s\S]*a fresh session[\s\S]*\/team codex[\s\S]*codex is not on your team[\s\S]*does not know "gemini"/);
  w.env.PATH = `${join(import.meta.dirname, "stand-ins-codex")}:${w.env.PATH}`;
  assert.match(w.loom([], ["/team codex", "100", "/team build codex", "/team auto"]), /Codex\. What do you pay[\s\S]*Plans and writes the tests +Codex[\s\S]*Builds: Codex[\s\S]*Reviews +Claude Code, opus, never the one that built/);
});

test("answers from the tool are read as data", () => {
  assert.equal(readReply("no json"), null);
  assert.doesNotMatch(readReply(JSON.stringify({ say: "a\u001b[2Jb" }))!.say, /\u001b/);
  const t = { title: "a", doneWhen: ["b"], waitsFor: [1, 2, 9] };
  assert.deepEqual(readPlan(JSON.stringify({ name: "../../X y", tickets: [t, t] }))!.tickets.map((x) => x.waitsFor), [[], [1]]);
  assert.equal(readPlan(JSON.stringify({ name: "../../X y", tickets: [t] }))!.name, "x-y");
  assert.equal(readPlan(JSON.stringify({ tickets: [{ title: "a", doneWhen: [] }] })), null);
  for (const x of ["https://github.com/me/a.b.git", "git@github.com:me/a.b.git", "me/a.b", "https://github.com/me/a.b/"]) assert.equal(repoName(x), "me/a.b");
  for (const x of ["me", "a/b/c", "https://evil.com/me/a", "--upload/x y"]) assert.equal(repoName(x), null);
});
