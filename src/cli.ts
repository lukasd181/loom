// The loom command. Any person or coding agent that can use a terminal can use it.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentNamed, installed } from "./agents/index.ts";
import { docker, local, stopBoxes, type Box } from "./box.ts";
import { readConfig } from "./config.ts";
import { github, LABELS, type Tracker } from "./github.ts";
import { hasTickets, localTickets } from "./local.ts";
import { readLog, readState, Recorder, type Board } from "./live.ts";
import { notice } from "./notice.ts";
import { buildTicket, reworkTicket, type Factory } from "./pipeline.ts";
import { Numbers } from "./numbers.ts";
import { Project, workPath } from "./project.ts";
import { Spend } from "./spend.ts";
import { brief } from "./screen.ts";
import { Stop, run } from "./system.ts";
import { useOwnTools } from "./signin.ts";
import { Crew } from "./team.ts";
import { makeTryout } from "./try.ts";
import { session, type Engine } from "./session.ts";
import { look, watch, type Look } from "./watch.ts";

const USAGE = `loom             Talk to loom: tell it an idea, or link a repo
loom <command>

  link [<repo>]     Talk about a project that exists: a GitHub link or a folder. Without one, pick from a list
  run [<ticket>]    Start building in the background: one ticket, or every ticket that is ready
       --keep-looking  Don't stop when nothing is left, wait for new tickets
       --here          Run in this terminal instead of the background
  watch             The live screen: what the agent is doing, its messages, tool calls and changes
  status            The same in a few lines
  stop              Stop. An unfinished ticket starts over next time
  doctor            Is everything in place?
  try [<folder>]    Make a tiny project to try loom on. "loom try tic-tac-toe" makes a small web game
       --github     Also make a private repo for it, with the ticket as an issue

Tickets are the files in this folder's tickets/ folder. Without that folder, they are its GitHub issues.
  --repo owner/name  Use this GitHub project instead
  --docker           Wall agents off in containers (not tested on a real Docker yet)`;

const HOME = join(homedir(), ".loom");

function readLogins(): void {
  const file = join(HOME, "env");
  if (!existsSync(file)) return;
  if (statSync(file).mode & 0o077) throw new Stop(`Other people on this computer can read ${file}. Run: chmod 600 ${file}`);
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const [, name, value] = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*["']?(.*?)["']?\s*$/) ?? [];
    if (name && value) process.env[name] ??= value;
  }
}

const LOCK = join(HOME, "lock");
function runner(): number | null {
  const pid = existsSync(LOCK) ? Number(readFileSync(LOCK, "utf8")) : 0;
  if (!pid) return null;
  try { process.kill(pid, 0); return pid; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM" ? pid : null; }
}
const ALREADY = "Loom is already running. See what it is doing: loom watch";

function lock(): void {
  const file = LOCK;
  if (runner()) throw new Stop(ALREADY);
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  writeFileSync(file, String(process.pid));
  process.on("exit", () => rmSync(file, { force: true }));
}

interface Here { tracker: Tracker; url: string }
async function projectHere(named: string | undefined): Promise<Here> {
  if (!named) {
    const top = await run(["git", "rev-parse", "--show-toplevel"]);
    const dir = top.out.trim();
    if (top.ok && hasTickets(dir)) return { tracker: localTickets(dir), url: dir };
  }
  const repo = named ?? (await repoHere());
  return { tracker: github(repo), url: `https://github.com/${repo}.git` };
}

async function repoHere(): Promise<string> {
  const r = await run(["git", "config", "--get", "remote.origin.url"]);
  const name = r.out.trim().match(/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/)?.[1];
  if (!name) throw new Stop("This folder has no tickets/ folder and is not a GitHub project. To make a project to try, run: loom try");
  return name;
}

async function runTickets({ tracker, url }: Here, box: Box, only: number | undefined, keepLooking: boolean): Promise<void> {
  lock();
  const live = new Recorder(HOME, tracker.repo, true);
  recorder = live;
  const factory: Factory = { tracker, box, home: HOME, url, live };
  if (!box.contained) live.note("Running directly on this computer, not in Docker. Agents work in a copy, but nothing walls them off from your files.\n");
  await tracker.prepare();
  live.board(await boardOf(tracker));
  let looking = false;
  const look = async () => {
    if (looking) return;
    looking = true;
    try { for (const text of await notice(HOME, tracker)) { live.tell(text); tellOwner(text); } } finally { looking = false; }
  };
  const build = async (n: number, work_: () => Promise<"merged" | "review" | "owner" | "later"> = () => buildTicket(factory, n)) => {
    // GitHub is watched while an agent works, too. A failed look is tried again.
    const eyes = setInterval(() => void look().catch(() => {}), 30_000);
    // The Mac stays awake while something is being built, not while loom waits.
    const awake = process.platform === "darwin" ? spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" }).on("error", () => {}) : null;
    let how;
    try { how = await work_(); } finally { awake?.kill(); clearInterval(eyes); }
    live.board(await boardOf(tracker)); if (how === "review" || how === "owner") tellOwner(how === "review" ? `Ticket ${n} is ready for you to look at.` : `Ticket ${n} needs you.`);
    return how;
  };
  if (only !== undefined) { await build(only); return; }
  let changed = true;
  for (;;) {
    const later = new Set<number>();
    let putBack = false;
    await look();
    for (;;) {
      // What the owner wrote comes before new tickets, because they are waiting for it.
      const [said] = await tracker.feedback();
      if (said) {
        if ((await build(said.ticket, () => reworkTicket(factory, said))) === "later") { putBack = true; break; }
        continue;
      }
      // Only one loom runs at a time, so a ticket still "in progress" was cut off and starts over.
      const next = (await tracker.waiting("ready", "working")).find((n) => !later.has(n));
      if (next === undefined) break;
      const { waitsFor } = await tracker.ticket(next);
      if ((await Promise.all(waitsFor.map((n) => tracker.ticket(n)))).some((t) => t.open)) { later.add(next); continue; }
      changed = true;
      if ((await build(next)) === "later") { later.add(next); putBack = true; }
    }
    if (changed) await look(); // closes what is finished now
    if (changed && !(await tracker.waiting("ready", "working", "review", "owner")).length) {
      // Nothing is open any more: what is on develop can go to main. Only the owner merges that.
      changed = false;
      const numbers = new Numbers(HOME);
      const merged = numbers.sinceRelease(tracker.repo);
      const url = await tracker.release("develop", [...(merged.length ? ["Try these before you merge:\n", ...merged.map((t) => `- [ ] ${t.title} (#${t.number})`), ""] : []), "Merge it with \"Create a merge commit\", so that both branches stay in step."].join("\n"));
      if (url) { live.release(url); numbers.add({ kind: "release", repo: tracker.repo, url }); tellOwner("Everything is merged. Have a look at the release."); }
    }
    if (!keepLooking) { live.note(later.size ? `Nothing more to do now. ${later.size} ticket(s) wait.` : `No tickets labeled "${LABELS.ready[0]}".`); return; }
    await new Promise((r) => setTimeout(r, putBack ? 5 * 60_000 : 30_000));
  }
}

async function boardOf(tracker: Tracker): Promise<Board> {
  const of = async (state: "ready" | "owner") => Promise.all((await tracker.waiting(state)).slice(0, 20).map((n) => tracker.ticket(n)));
  const [ready, owner] = await Promise.all([of("ready"), of("owner")]);
  return { waiting: ready.map(({ number, title }) => ({ number, title })), needs: owner.map(({ number, title, url }) => ({ number, title, where: url.replace(/^.*\/(tickets\/)/, "$1") })) };
}

function tellOwner(text: string): void {
  if (process.platform !== "darwin") return;
  void run(["osascript", "-e", "on run argv", "-e", 'display notification (item 1 of argv) with title "Loom"', "-e", "end run", text]);
}

/** Starts loom again, on its own, so that closing the terminal doesn't end it. Returns what to tell the owner. */
async function inBackground(argv: string[], cwd = process.cwd()): Promise<{ on: string | null; said: string }> {
  if (runner()) throw new Stop(ALREADY);
  mkdirSync(join(HOME, "live"), { recursive: true, mode: 0o700 });
  const errors = join(HOME, "live", "errors.log");
  const fd = openSync(errors, "w");
  const child = spawn(process.execPath, [process.argv[1]!, ...argv, "--here"], { cwd, detached: true, stdio: ["ignore", "ignore", fd] });
  closeSync(fd);
  const began = Date.now();
  let ended = false;
  child.on("exit", () => { ended = true; });
  const working = () => { const s = readState(HOME); return s && s.startedAt >= began && s.now?.step === "build"; };
  while (!ended && !working() && Date.now() - began < 10_000) await new Promise((r) => setTimeout(r, 100));
  child.unref();
  const said = ended ? readFileSync(errors, "utf8").trim() : "";
  if (said) throw new Stop(said);
  if (ended) return { on: null, said: readLog(HOME).trim().split("\n").at(-1) ?? "" };
  const state = readState(HOME);
  return { on: state && state.startedAt >= began && state.now ? `#${state.now.number}, ${state.now.title}` : "", said: "" };
}

const engine: Engine = {
  home: HOME,
  running: () => runner() !== null,
  project: () => readState(HOME)?.project,
  stop,
  problem() { const f = join(HOME, "live", "errors.log"); return existsSync(f) ? readFileSync(f, "utf8").trim() : ""; },
  async start(p) {
    const { on, said } = await inBackground(["run", "--keep-looking", ...(p.onGitHub ? ["--repo", p.tracker.repo] : [])], p.dir);
    if (on === null) return said;
    return `Building in the background${on ? `: ${on}` : ""}.\n/watch shows it live. Loom merges safe tickets itself and tells you here when something waits for you.`;
  },
  watch: async (p) => watch(lookAt(p), stop),
  status: async (p) => brief(await look(lookAt(p), { cols: 100, rows: 40, tab: 0, scroll: 0, color: false })),
};
const lookAt = (here: Pick<Here, "tracker" | "url"> | null): Look => {
  const same = here && hasTickets(here.url) && readState(HOME)?.project === here.tracker.repo;
  return { home: HOME, running: () => runner() !== null, ...(same ? { board: () => boardOf(here.tracker) } : {}) };
};

async function stop(): Promise<void> {
  const pid = runner();
  if (!pid) return;
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 100 && runner(); i++) await new Promise((r) => setTimeout(r, 100));
  if (runner()) throw new Stop(`Loom does not stop. Its process number is ${pid}.`);
}

const whatToShow = async (): Promise<Look> => lookAt(await projectHere(named).catch(() => null));

async function doctor({ tracker, url }: Here, box: Box): Promise<void> {
  let failed = false;
  const name = url.startsWith("https:") ? tracker.repo : url;
  const line = (ok: boolean, text: string, fix: string) => { failed ||= !ok; console.log(`${ok ? "ok  " : "FAIL"}  ${text}${ok ? "" : `\n      ${fix}`}`); };
  const works = async (...argv: string[]) => (await run(argv, { timeoutMs: 30_000 })).ok;
  if (box.contained) line(await works("docker", "info"), "Docker is running", "Install and start Docker Desktop: https://www.docker.com/products/docker-desktop");
  if (url.startsWith("https:")) line(await works("gh", "auth", "status"), "GitHub CLI is signed in", "Install it from https://cli.github.com, then run: gh auth login");
  const project = new Project(workPath(HOME, tracker.repo, "repo.git"), url);
  try {
    await project.update();
    const main = (await project.commit("develop")) ?? (await project.commit("main")) ?? (await project.commit("master"));
    const text = main && (await project.file(main, "loom.json"));
    line(Boolean(text), `${name} has a loom.json`, "Add one. {} is enough to start with.");
    if (text) {
      const config = readConfig(text);
      if (config.agent !== "auto") agentNamed(config.agent);
      line((await project.commit(config.base)) !== null, `${name} has a ${config.base} branch`, `Create it: git branch ${config.base}`);
    }
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    line(false, `${name} can be read`, e.message);
  }
  for (const id of Object.keys(new Crew(HOME).team().tools)) {
    const agent = agentNamed(id);
    if (!box.ownLogin) { line(agent.login.some((n) => process.env[n]), `${agent.name} can sign in`, agent.loginHelp); continue; }
    const there = await installed(agent);
    const state = there ? await agent.check() : { ok: false, problem: "not installed" };
    line(state.ok, `${agent.name} is installed and signed in`, `It is ${state.problem}. ${there ? agent.loginHelp : `Start loom and type: /team ${id}`}`);
  }
  const used = new Spend(HOME).day();
  console.log(`\nUsed today: about $${used.usd.toFixed(2)}, ${used.tokens.toLocaleString("en-US")} tokens.`);
  if (failed) throw new Stop("Fix the FAIL lines first.");
}

const args = process.argv.slice(2);
const at = args.indexOf("--repo");
const named = at < 0 ? undefined : args.splice(at, 2)[1];
const box = args.includes("--docker") ? docker : local;
const FLAGS = ["--keep-looking", "--here", "--docker", "--github"];
const unknown = args.find((a) => a.startsWith("--") && a !== "--help" && !FLAGS.includes(a));
const [command, value] = args.filter((a) => !FLAGS.includes(a));
let recorder: Recorder | undefined;

const quit = (code: number) => { recorder?.end(); void stopBoxes().finally(() => process.exit(code)); };
process.on("SIGINT", () => { console.log("\nStopping. An unfinished ticket starts over next time."); quit(130); });
process.on("SIGTERM", () => quit(143));
process.on("exit", () => recorder?.end());

useOwnTools(HOME);
try {
  if (unknown) throw new Stop(`Loom does not know ${unknown}.\n\n${USAGE}`);
  if (command === undefined && !args.includes("--help")) {
    readLogins();
    const top = (await run(["git", "rev-parse", "--show-toplevel"])).out.trim();
    await session(engine, named ?? (top && existsSync(join(top, "loom.json")) ? top : null));
  } else if (command === "link") {
    readLogins();
    await session(engine, value ?? "");
  } else if (command === "run" && !args.includes("--here")) {
    if (value !== undefined && !/^#?\d+$/.test(value)) throw new Stop("Give the ticket's number, for example: loom run 7");
    await projectHere(named); // says at once when there is no project here
    const { on, said } = await inBackground(process.argv.slice(2));
    console.log(on === null ? said : `Loom is working in the background${on ? ` on ${on}` : ""}.\n\n  loom watch    the live screen (use another terminal, or this one)\n  loom status   a quick look\n  loom stop     stop it`);
  } else if (command === "watch" && process.stdout.isTTY && process.stdin.isTTY) await watch(await whatToShow(), stop);
  else if (command === "watch" || command === "status") console.log(brief(await look(await whatToShow(), { cols: 100, rows: 40, tab: 0, scroll: 0, color: false })));
  else if (command === "stop") {
    const was = runner();
    await stop();
    console.log(was ? "Stopped. An unfinished ticket starts over next time." : "Loom is not running.");
  } else if (command === "run") {
    if (value !== undefined && !/^#?\d+$/.test(value)) throw new Stop("Give the ticket's number, for example: loom run 7");
    readLogins();
    await runTickets(await projectHere(named), box, value === undefined ? undefined : Number(value.replace("#", "")), args.includes("--keep-looking"));
  } else if (command === "doctor") {
    readLogins();
    await doctor(await projectHere(named), box);
  } else if (command === "try") await makeTryout(value ?? "loom-tryout", args.includes("--github"));
  else {
    console.log(USAGE);
    process.exitCode = command === "help" || args.includes("--help") || command === "--help" ? 0 : 1;
  }
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
