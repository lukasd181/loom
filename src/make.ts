// Makes projects, and puts an approved plan into one: pass/fail tests on the base branch, and one ticket for each piece.
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { local, type Box } from "./box.ts";
import { DEFAULTS, readConfig, type Config } from "./config.ts";
import { inspectSecrets } from "./gates.ts";
import { github, type Tracker } from "./github.ts";
import { testsPrompt, type Plan, type PlanTicket, type Stack, type Starter } from "./lead.ts";
import { hasTickets, localTickets } from "./local.ts";
import { commitRule, quiet } from "./pipeline.ts";
import { asOwner, Project, readFromBox, workPath } from "./project.ts";
import { Spend } from "./spend.ts";
import { Stop, must, run, tail } from "./system.ts";
import { Crew } from "./team.ts";

const STARTERS = join(import.meta.dirname, "..", "starters");
const LOGIN = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];

const git = (dir: string, ...a: string[]) => must(["git", ...LOGIN, "-C", dir, ...a]);
async function commitAll(dir: string, message: string): Promise<void> {
  await git(dir, "add", "-A");
  await git(dir, ...(await asOwner(dir)), "commit", "-q", "-m", message);
}

/** Copies a ready-made folder and makes it a Git project. */
export async function startFolder(from: string, dir: string, fill: Record<string, string> = {}): Promise<void> {
  cpSync(from, dir, { recursive: true, filter: (p) => !/[\\/](node_modules|dist)$/.test(p) });
  renameSync(join(dir, "gitignore"), join(dir, ".gitignore"));
  for (const [file, text] of Object.entries(fill)) writeFileSync(join(dir, file), text);
  await git(dir, "init", "-q", "-b", "develop");
  await commitAll(dir, "Start");
}

/** The owner's name on GitHub. Says what is missing when loom can't make a repo. */
export async function gitHubName(): Promise<string> {
  const auth = await run(["gh", "auth", "status", "--hostname", "github.com"]);
  if (!auth.ok) throw new Stop("The GitHub CLI is not installed or not signed in. Install it from https://cli.github.com, then run: loom, then /login");
  const scopes = `${auth.out}${auth.err}`.match(/Token scopes:.*/)?.[0];
  if (scopes && !scopes.includes("workflow")) throw new Stop("The GitHub CLI may not add automatic checks to a repo yet. Allow it with: gh auth refresh --hostname github.com --scopes workflow");
  return must(["gh", "api", "user", "--jq", ".login"]);
}
export const repoExists = async (repo: string): Promise<boolean> => (await run(["gh", "api", `repos/${repo}`])).ok;

/** Makes the private repo and pushes the folder to it. */
export async function publish(dir: string, repo: string): Promise<void> {
  await must(["gh", "repo", "create", repo, "--private"]);
  await fill(dir, repo);
}
async function fill(dir: string, repo: string): Promise<void> {
  await git(dir, "remote", "add", "origin", `https://github.com/${repo}.git`);
  await git(dir, "push", "-q", "origin", "develop:main", "develop:develop");
  await git(dir, "fetch", "-q", "origin");
  await git(dir, "branch", "-q", "--set-upstream-to=origin/develop");
}

/** Only checked pull requests may change main and develop. False when GitHub refuses, as it does for private repos without GitHub Pro. */
export async function protect(repo: string): Promise<boolean> {
  const rules = {
    name: "Checks", target: "branch", enforcement: "active",
    conditions: { ref_name: { include: ["refs/heads/main", "refs/heads/develop"], exclude: [] } },
    rules: [
      { type: "deletion" }, { type: "non_fast_forward" },
      { type: "pull_request", parameters: { required_approving_review_count: 0, dismiss_stale_reviews_on_push: false, require_code_owner_review: false, require_last_push_approval: false, required_review_thread_resolution: false } },
      { type: "required_status_checks", parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: "check" }] } },
    ],
  };
  return (await run(["gh", "api", "--method", "POST", `repos/${repo}/rulesets`, "--input", "-"], { input: JSON.stringify(rules) })).ok;
}

/** A project loom works on. */
export interface Linked { tracker: Tracker; url: string; /** The owner's own copy. */ dir: string; onGitHub: boolean; private?: boolean;
  /** Set when the repo has no project in it yet: nothing at all, or only things like a README. */
  blank?: "empty" | "readme";
}
export interface Rules { base: string; config: Config; /** The text of a loom.json that still has to be added. */ missing: string | null }

// Not the copy that builds use, because both can be busy at the same time.
const copyOf = (home: string, p: Pick<Linked, "tracker" | "url">) => new Project(workPath(home, p.tracker.repo, "plan.git"), p.url);
export const repoName = (text: string): string | null => text.trim().replace(/\/+$/, "").match(/^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:|github\.com\/)?([\w-]+\/[\w.-]+?)(?:\.git)?$/)?.[1] ?? null;

const originOf = async (dir: string) => repoName((await run(["git", "-C", dir, "config", "--get", "remote.origin.url"])).out);

/** What the owner means: a folder on this computer, a repo on GitHub, or a folder that belongs to one. */
export async function whichProject(what: string): Promise<{ repo: string | null; dir: string | null }> {
  if (!/^[.~/]/.test(what)) {
    const repo = repoName(what);
    if (!repo) throw new Stop(`"${what}" is not a GitHub repo. Give its link, like https://github.com/you/project, or a folder, like ./project`);
    return { repo, dir: null };
  }
  const folder = what.replace(/^~(?=\/|$)/, homedir());
  const top = existsSync(folder) ? await run(["git", "-C", folder, "rev-parse", "--show-toplevel"]) : null;
  if (!top?.ok) throw new Stop(`${what} is not a folder with a Git project.`);
  const dir = top.out.trim();
  return { repo: hasTickets(dir) ? null : await originOf(dir), dir };
}

/** Connects to it. A repo is cloned into `into` when it isn't on this computer yet. */
export async function link({ repo, dir }: { repo: string | null; dir: string | null }, into: string): Promise<Linked> {
  if (!repo) return { tracker: localTickets(dir!), url: dir!, dir: dir!, onGitHub: false };
  const seen = await run(["gh", "api", `repos/${repo}`]);
  if (!seen.ok) throw new Stop(`GitHub has no ${repo}, or this account can't see it.`);
  const { full_name: name = repo, permissions, private: hidden = false } = JSON.parse(seen.out) as { full_name?: string; private?: boolean; permissions?: { push?: boolean } };
  if (permissions?.push === false) throw new Stop(`You can read ${name}, but not change it. Fork it on GitHub and link your fork.`);
  const url = `https://github.com/${name}.git`;
  const blank = await howBlank(name);
  return { tracker: github(name), url, dir: dir ?? join(into, name.split("/")[1]!), onGitHub: true, private: hidden, ...(blank ? { blank } : {}) };
}

/** Gets the owner a copy of their own, next to where loom was started. */
export async function getCopy(p: Linked): Promise<Linked> {
  if (!p.onGitHub) return p;
  for (let i = 1; i < 100; i++) {
    const dir = i === 1 ? p.dir : `${p.dir}-${i}`;
    if (!existsSync(dir)) {
      mkdirSync(dirname(dir), { recursive: true });
      await must(["git", ...LOGIN, "clone", "-q", p.url, dir]);
      return { ...p, dir };
    }
    if ((await originOf(dir))?.toLowerCase() === p.tracker.repo.toLowerCase()) return { ...p, dir };
  }
  throw new Stop(`Every folder like ${p.dir} is taken.`);
}

async function howBlank(repo: string): Promise<Linked["blank"]> {
  const branches = JSON.parse(await must(["gh", "api", `repos/${repo}/branches?per_page=2`])) as { name: string }[];
  if (!branches.length) return "empty";
  if (branches.length > 1) return undefined;
  const { tree } = JSON.parse(await must(["gh", "api", `repos/${repo}/git/trees/${encodeURIComponent(branches[0]!.name)}`])) as { tree: { path: string }[] };
  return tree.every((f) => /^(README(\.\w+)?|LICENSE(\.\w+)?|\.gitignore|\.gitattributes)$/i.test(f.path)) ? "readme" : undefined;
}

/** Puts the project's current code in a folder of its own for the lead to read, and works out how it is checked. */
export async function readProject(home: string, p: Linked): Promise<{ folder: string; rules: Rules }> {
  const project = copyOf(home, p);
  await project.update();
  const main = p.onGitHub ? (JSON.parse(await must(["gh", "api", `repos/${p.tracker.repo}`])) as { default_branch?: string }).default_branch : (await run(["git", "-C", p.dir, "branch", "--show-current"])).out.trim();
  const names = ["develop", "main", "master", ...(main ? [main] : [])];
  let commit: string | null = null;
  for (const n of names) commit ??= await project.commit(n);
  if (!commit) throw new Stop("This project has no commits yet. Commit something first, or start from an idea instead.");
  const folder = workPath(home, p.tracker.repo, "read");
  const text = await project.file(commit, "loom.json");
  if (text !== null) {
    const config = readConfig(text);
    const base = await project.commit(config.base);
    if (!base) throw new Stop(`loom.json says work starts from "${config.base}", but there is no branch with that name.`);
    await project.checkout(base, folder);
    return { folder, rules: { base, config, missing: null } };
  }
  await project.checkout(commit, folder);
  const found = await guess(project, commit);
  return { folder, rules: { base: commit, config: readConfig(found), missing: found } };
}

/** loom.json for a project that has none. */
async function guess(project: Project, commit: string): Promise<string> {
  const text = await project.file(commit, "package.json");
  if (text === null) throw new Stop("Loom can only check JavaScript and TypeScript projects so far, and this one has no package.json in its main folder.");
  const { scripts = {}, dependencies = {}, devDependencies = {} } = JSON.parse(text) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const has = async (f: string) => (await project.file(commit, f)) !== null;
  const uses = (name: string) => name in dependencies || name in devDependencies;
  const install = (await has("pnpm-lock.yaml")) ? "npx --yes pnpm install --frozen-lockfile" : (await has("yarn.lock")) ? "npx --yes yarn install --frozen-lockfile" : (await has("package-lock.json")) ? DEFAULTS.install : "npm install --no-audit --no-fund";
  const runner = uses("vitest") ? "vitest" : uses("jest") ? "jest" : "node";
  // The tests of tickets that aren't built yet must not count as broken, so the normal test run leaves them out.
  const tests = !scripts.test || /no test specified/.test(scripts.test) ? [] : [{ vitest: 'npx vitest run --exclude "acceptance/**"', jest: "npx jest --testPathIgnorePatterns /node_modules/ /acceptance/", node: "npm test" }[runner]];
  const checks = [...["typecheck", "type-check", "check-types", "lint", "build"].filter((s) => scripts[s]).map((s) => `npm run ${s}`), ...tests];
  if (!checks.length) throw new Stop("Loom found nothing that checks this project: no test, typecheck, lint or build script in package.json. Without that it can't tell good work from bad. Add one first.");
  return `${JSON.stringify({ install, checks, test: { vitest: "npx vitest run {files}", jest: "npx jest {files}", node: "node --test {files}" }[runner] }, null, 2)}\n`;
}

export async function freeName(name: string, base: string, owner: string | null): Promise<string> {
  for (let i = 1; i < 100; i++) {
    const n = i === 1 ? name : `${name}-${i}`;
    if (!existsSync(join(base, n)) && !(owner && (await repoExists(`${owner}/${n}`)))) return n;
  }
  throw new Stop(`Every name like "${name}" is taken.`);
}

const bullets = (items: string[]) => items.map((i) => `- ${i}`).join("\n");
const planText = (plan: Plan, stack: Stack): string => [
  `# ${plan.name}`, plan.outcome, `## Tech stack\n\n${stack.name}. ${stack.why}`,
  ...(plan.decisions.length ? [`## Decided\n\n${bullets(plan.decisions)}`] : []),
  ...(plan.assumptions.length ? [`## Assumed\n\n${bullets(plan.assumptions)}`] : []),
].join("\n\n") + "\n";

/** A new project from a starter, in a folder of loom's own until its tests are ready. */
export async function newProject(home: string, plan: Plan, stack: Stack, name: string): Promise<Linked> {
  const dir = join(home, "new", name);
  rmSync(dir, { recursive: true, force: true });
  rmSync(workPath(home, localTickets(dir).repo), { recursive: true, force: true });
  mkdirSync(join(home, "new"), { recursive: true });
  const from = join(STARTERS, stack.use as Starter);
  const title = name.replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase());
  const fill: Record<string, string> = { "PLAN.md": planText(plan, stack) };
  for (const f of readdirSync(from, { recursive: true, encoding: "utf8" })) {
    if (/node_modules|\.json$/.test(f) || !/\.(tsx?|html|md)$/.test(f)) continue;
    const text = readFileSync(join(from, f), "utf8");
    if (text.includes("{{NAME}}")) fill[f] = text.replaceAll("{{NAME}}", () => title);
  }
  await startFolder(from, dir, fill);
  return { tracker: localTickets(dir), url: dir, dir, onGitHub: false };
}

/** Moves it to where the owner wants it: a folder, a new private repo, or a repo they made that is still blank. */
export async function settle(from: Linked, dir: string, repo: string | null, blank?: Linked["blank"]): Promise<Linked> {
  const there = (r: string): Linked => ({ tracker: github(r), url: `https://github.com/${r}.git`, dir, onGitHub: true });
  if (repo && blank === "readme") {
    // Their files stay as they are, and so does their main branch.
    await must(["git", ...LOGIN, "clone", "-q", there(repo).url, dir]);
    await git(dir, "checkout", "-q", "-b", "develop");
    const ignore = existsSync(join(dir, ".gitignore")) ? readFileSync(join(dir, ".gitignore"), "utf8") : null;
    cpSync(from.dir, dir, { recursive: true, force: false, filter: (p) => p !== join(from.dir, ".git") });
    if (ignore !== null) writeFileSync(join(dir, ".gitignore"), `${ignore.trimEnd()}\n${readFileSync(join(from.dir, ".gitignore"), "utf8")}`);
    await commitAll(dir, "Start");
    await git(dir, "push", "-q", "--set-upstream", "origin", "develop");
  } else {
    cpSync(from.dir, dir, { recursive: true, errorOnExist: true, force: false });
    if (repo) await (blank ? fill(dir, repo) : publish(dir, repo));
  }
  rmSync(from.dir, { recursive: true, force: true });
  if (repo) return there(repo);
  mkdirSync(join(dir, "tickets"), { recursive: true });
  return { tracker: localTickets(dir), url: dir, dir, onGitHub: false };
}

export interface Written { file: string; ext: string; names: string[] }

const asks = (t: PlanTicket): string => [
  ...(t.why ? [`**Why:** ${t.why}`] : []), `**Done when:**\n${bullets(t.doneWhen)}`,
  ...(t.notIncluded.length ? [`**Not included:**\n${bullets(t.notIncluded)}`] : []), ...(t.askIf.length ? [`**Ask me if:**\n${bullets(t.askIf)}`] : []),
].join("\n\n");

const BROKEN = /SyntaxError|Cannot find (module|package)|Failed to resolve import|ERR_MODULE_NOT_FOUND|No test (files|suite) found/;

/** Another agent writes the pass/fail test of every ticket, before anyone builds. Loom takes over only those files. */
export async function writeTests(home: string, p: Linked, rules: Rules, plan: Plan, say: (text: string) => void, box: Box = local): Promise<Written[]> {
  const { config, base } = rules;
  const project = copyOf(home, p);
  await project.update();
  const pkg = JSON.parse((await project.file(base, "package.json")) ?? "{}") as { dependencies?: Record<string, string> };
  const typed = (await project.file(base, "tsconfig.json")) !== null;
  const ext = `${typed ? ".ts" : ".js"}${pkg.dependencies?.react ? "x" : ""}`;
  const crew = new Crew(home);
  const spend = new Spend(home);
  const folder = workPath(home, p.tracker.repo, "tests");
  const [work, out, clean] = [join(folder, "work"), join(folder, "out"), join(folder, "check")];
  await project.checkout(base, work, "work");
  const sh = (command: string) => box.run({ work: clean, argv: ["sh", "-c", command], timeoutMs: 15 * 60_000 });
  let problems: string[] = [];
  for (let round = 0; round < 3; round++) {
    const { agent, model } = crew.first("plan");
    const login = agent.login.find((n) => process.env[n]);
    say(round ? "fixing the pass/fail tests" : "writing the pass/fail tests");
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    const usd = Math.min(5, spend.allowance(`${p.tracker.repo}#tests-${Date.now()}`, config.limits));
    const r = await box.run({
      work, out, secrets: login ? [login] : [], timeoutMs: 30 * 60_000, argv: agent.argv({ usd, ...(model ? { model } : {}), contained: box.contained, out }),
      input: testsPrompt({
        ext, checks: config.checks, test: config.test, report: join(out, "report.json"), problems, commit: commitRule(agent.commits),
        tickets: plan.tickets.map((t, i) => `\n# Ticket ${i + 1}: ${t.title}\n\n${asks(t)}`),
      }),
    });
    const { usage, failure } = agent.read(r);
    spend.add("planning", usage, agent.id);
    if (r.timedOut) throw new Stop(`${agent.name} was still writing the tests after 30 minutes, so it was stopped.`);
    if (failure?.kind === "limit") { crew.limit(agent.id, failure.message); round--; continue; }
    if (failure) throw new Stop(`${agent.name} could not write the tests: ${failure.message}`);

    let names: Record<string, unknown> = {};
    try { names = (JSON.parse(readFromBox(join(out, "report.json")) ?? "{}") as { names?: Record<string, unknown> }).names ?? {}; } catch { /* no names, then */ }
    problems = [];
    const written: Written[] = [];
    for (let i = 1; i <= plan.tickets.length; i++) {
      const from = join(work, "acceptance");
      const packed = lstatSync(from, { throwIfNoEntry: false })?.isDirectory() ? readFromBox(join(from, `${i}.test${ext}`)) : null;
      if (packed === null) problems.push(`acceptance/${i}.test${ext} is missing.`);
      else if (inspectSecrets(packed)) problems.push(`acceptance/${i}.test${ext} contains something that looks like a password or key. Remove it.`);
      else { const n = names[String(i)]; written.push({ file: packed, ext, names: Array.isArray(n) ? n.filter((x): x is string => typeof x === "string").map((x) => x.replace(/\s+/g, " ").slice(0, 300)).slice(0, 30) : [] }); }
    }
    if (problems.length) continue;

    say("checking the tests");
    await project.checkout(base, clean);
    if (rules.missing !== null) writeFileSync(join(clean, "loom.json"), rules.missing);
    mkdirSync(join(clean, "acceptance"), { recursive: true });
    written.forEach((w, i) => writeFileSync(join(clean, "acceptance", `${i + 1}.test${ext}`), w.file));
    const installed = await sh(config.install);
    if (!installed.ok) throw new Stop(`The project can't be installed, so nothing can be checked:\n${tail(`${installed.out}\n${installed.err}`, 1500)}`);
    for (let i = 1; i <= written.length; i++) {
      const name = `acceptance/${i}.test${ext}`;
      const t = await sh(config.test.replace("{files}", name));
      if (t.ok) problems.push(`${name} already passes on the code as it is now, so it proves nothing.`);
      else if (BROKEN.test(`${t.out}${t.err}`)) problems.push(`${name} does not even start:\n${tail(`${t.out}\n${t.err}`, 2000)}`);
    }
    for (const c of config.checks) {
      const t = await sh(c);
      if (!t.ok) problems.push(`With your files in place, this fails: ${c}\n${tail(`${t.out}\n${t.err}`, 2000)}`);
    }
    if (!problems.length) { rmSync(folder, { recursive: true, force: true }); return written; }
  }
  throw new Stop(`The pass/fail tests are still not right after 3 tries, so nothing was started:\n${problems.map((x) => `- ${x.split("\n").slice(0, 3).join(" ").slice(0, 400)}`).join("\n")}`);
}

/** Makes the tickets, puts their tests on the base branch, and only then marks the tickets as ready. Returns a pull request when GitHub wants one for the tests. */
export async function addTickets(home: string, p: Linked, rules: Rules, plan: Plan, tests: Written[], extra: Record<string, string> = {}): Promise<{ numbers: number[]; pull: string | null }> {
  const { config } = rules;
  await p.tracker.prepare();
  const project = copyOf(home, p);
  await project.update();
  const base = (await project.commit(config.base)) ?? rules.base;
  const numbers: number[] = [];
  for (const [i, t] of plan.tickets.entries()) {
    const names = tests[i]!.names.length ? `\n\n**Names the test looks for:**\n${bullets(tests[i]!.names)}` : "";
    const waits = t.waitsFor.length ? `\n\nWaits for: ${t.waitsFor.map((n) => `#${numbers[n - 1]}`).join(", ")}` : "";
    numbers.push(await p.tracker.create(quiet(t.title), `${quiet(`${asks(t)}${names}`)}${waits}`));
  }

  const folder = workPath(home, p.tracker.repo, "plan");
  await project.checkout(base, folder, "plan");
  for (const [f, text] of Object.entries({ ...extra, ...(rules.missing !== null ? { "loom.json": rules.missing } : {}) })) writeFileSync(join(folder, f), text);
  mkdirSync(join(folder, "acceptance"), { recursive: true });
  tests.forEach((t, i) => writeFileSync(join(folder, "acceptance", `${numbers[i]}.test${t.ext}`), t.file));
  await commitAll(folder, `Pass/fail tests for ${numbers.map((n) => `ticket ${n}`).join(", ")}`);
  await project.git("fetch", "-q", "--no-tags", folder, "+HEAD:refs/loom/plan");
  const head = await project.git("rev-parse", "refs/loom/plan");
  rmSync(folder, { recursive: true, force: true });

  let pull: string | null = null;
  if (!p.onGitHub && (await git(p.dir, "branch", "--show-current")) === config.base) {
    // The owner has this branch open, so it moves together with their files.
    await git(p.dir, "fetch", "-q", "--no-tags", project.dir, "refs/loom/plan");
    await git(p.dir, "merge", "-q", "--ff-only", "FETCH_HEAD");
  } else {
    try { await project.push(head, config.base); } catch (e) {
      if (!p.onGitHub) throw e;
      const branch = `ticket/tests-${numbers[0]}-${randomBytes(3).toString("hex")}`;
      await project.push(head, branch);
      pull = (await p.tracker.openPull({ title: `Pass/fail tests for ${numbers.length} ticket(s)`, head: branch, base: config.base, body: "These tests decide when the tickets are done. Merge this first." })).text;
    }
  }
  for (const n of numbers) await p.tracker.move(await p.tracker.ticket(n), "ready");
  return { numbers, pull };
}
