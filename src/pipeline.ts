// One ticket, from "ready" to an open pull request. The order of the steps is this file, not an instruction to an agent.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentNamed, type Agent, type Usage } from "./agents/index.ts";
import type { Box } from "./box.ts";
import { readConfig, type Config } from "./config.ts";
import { inspect, verify, type Check } from "./gates.ts";
import type { Ticket, Tracker } from "./github.ts";
import type { Recorder } from "./live.ts";
import { Project, readFromBox, workPath } from "./project.ts";
import { Spend } from "./spend.ts";
import { Later, NeedsOwner, Stop, tail } from "./system.ts";

export interface Factory { tracker: Tracker; box: Box; home: string; url: string; live: Recorder }
interface Report { status: "done" | "blocked"; summary: string; question: string; notChecked: string[] }

const PROMPT = readFileSync(join(import.meta.dirname, "..", "prompts", "build.md"), "utf8");
const words = (x: unknown): string => (typeof x === "string" ? x.trim() : "");

/** Text an agent wrote must not call anyone or point at other tickets once it is on GitHub. */
export const quiet = (text: string): string => text.replace(/[@#](?=\w)/g, "$&\u200b").replaceAll("<!--", "&lt;!--").slice(0, 5000);

export function readReport(text: string | null): Report | null {
  try {
    const r = JSON.parse(text ?? "") as Record<string, unknown>;
    if (r.status !== "done" && r.status !== "blocked") return null;
    return { status: r.status, summary: words(r.summary), question: words(r.question), notChecked: Array.isArray(r.notChecked) ? r.notChecked.map(words).filter(Boolean) : [] };
  } catch { return null; }
}

export function promptFor(ticket: Ticket, config: Config, acceptance: string[], report: string, problems: string[]): string {
  const rules = Object.entries({
    CHECKS: [config.test.replace("{files}", acceptance.join(" ")), ...config.checks].map((c) => `   - \`${c}\``).join("\n"),
    ACCEPTANCE: acceptance.join("`, `"),
    PROTECTED: config.protected.map((p) => `\`${p}\``).join(", "),
    REPORT: report,
  }).reduce((text, [key, value]) => text.replaceAll(`{{${key}}}`, () => value), PROMPT);
  return [
    rules,
    `\n# Ticket ${ticket.number}: ${ticket.title}\n\n${ticket.body}`,
    ...(ticket.comments.length ? [`\n# What the owner added\n\n${ticket.comments.join("\n\n")}`] : []),
    ...(problems.length ? [
      "\n# Earlier work\n\nSomeone already worked on this ticket, and their commits are on this branch. It is not ready. Look at what is there, then fix the cause of every point below.",
      ...problems.map((p, i) => `\n## Problem ${i + 1}\n\n${p}`),
    ] : []),
  ].join("\n");
}

function loginFor(agent: Agent, box: Box): string[] {
  const name = agent.login.find((n) => process.env[n]);
  if (!name && box.ownLogin) return [];
  if (!name) throw new Stop(`${agent.name} is not signed in for loom. ${agent.loginHelp}`);
  return [name];
}

/** Builds one ticket. Whatever happens, its label on GitHub says where it ended up. */
export async function buildTicket(f: Factory, number: number): Promise<"review" | "owner" | "later"> {
  const ticket = await f.tracker.ticket(number);
  if (!ticket.open) throw new Stop(`Ticket ${number} is closed.`);
  f.live.begin(number, ticket.title);
  await f.tracker.move(ticket, "working");
  try {
    const url = await work(f, ticket);
    await f.tracker.move(ticket, "review");
    f.live.say(`ready for you to look at: ${url}`);
    f.live.finish("review", url);
    return "review";
  } catch (e) {
    if (e instanceof Later || e instanceof Stop) {
      await f.tracker.move(ticket, "ready");
      f.live.finish("later", e.message);
      if (e instanceof Stop) throw e;
      f.live.say(`put back for later: ${e.message}`);
      return "later";
    }
    const why = e instanceof NeedsOwner ? e.message : `Something went wrong that has nothing to do with the ticket: ${(e as Error).stack}`;
    await f.tracker.comment(ticket, `**This needs an answer.**\n\n${quiet(why)}\n\nWhen it is settled, write your answer here and set the ticket to \`ready\` again.`);
    await f.tracker.move(ticket, "owner");
    f.live.say(`needs you: ${why.split("\n")[0]}`);
    f.live.finish("owner", why);
    return "owner";
  }
}

async function work(f: Factory, ticket: Ticket): Promise<string> {
  const { repo } = f.tracker;
  const say = (text: string) => f.live.say(text);
  const project = new Project(workPath(f.home, repo, "repo.git"), f.url);
  await project.update();

  // The rules come from GitHub's "develop" or "main", never from the work.
  const [first] = (await Promise.all(["develop", "main", "master"].map((b) => project.commit(b)))).filter((c) => c !== null);
  if (!first) throw new Stop(`${repo} has no develop, main or master branch.`);
  const text = await project.file(first, "loom.json");
  if (text === null) throw new Stop(`${repo} has no loom.json.`);
  const config = readConfig(text);
  const base = await project.commit(config.base);
  if (!base) throw new Stop(`${repo} has no branch called ${config.base}.`);

  for (const other of ticket.waitsFor) if ((await f.tracker.ticket(other)).open) throw new Later(`it waits for ticket ${other}`);
  const acceptance = (await project.files(base, "acceptance")).filter((p) => new RegExp(`^acceptance/${ticket.number}[.-].*test\\.[cm]?[jt]sx?$|^acceptance/${ticket.number}/.*\\.test\\.[cm]?[jt]sx?$`).test(p));
  if (!acceptance.length && (await project.git("for-each-ref", "--format=%(refname)", "refs/remote/ticket/")).includes("/ticket/tests-")) throw new Later(`its pass/fail test is not on ${config.base} yet. Merge the pull request with the tests`);
  if (!acceptance.length) throw new NeedsOwner(`This ticket has no pass/fail test. Add one on ${config.base}, named like acceptance/${ticket.number}.test.ts.`);

  const agent = agentNamed(config.agent);
  const login = loginFor(agent, f.box);
  await f.box.prepare();

  const key = `${repo}#${ticket.number}`;
  const spend = new Spend(f.home);
  const folder = workPath(f.home, repo, `ticket-${ticket.number}`);
  const [mine, out, clean] = [join(folder, "work"), join(folder, "out"), join(folder, "check")];
  await project.checkout(base, mine, "work");

  const used: Usage = { usd: 0, tokens: 0 };
  let problems: string[] = [];
  let report: Report | null = null;
  for (let round = 0; round <= config.limits.fixRounds; round++) {
    say(round ? `fixing ${problems.length} problem(s), round ${round} of ${config.limits.fixRounds}` : `building with ${agent.name}`);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });

    const most = spend.allowance(key, config.limits);
    f.live.step("build", { agent: agent.name, round: round + 1, rounds: config.limits.fixRounds + 1, allowed: most });
    const input = promptFor(ticket, config, acceptance, `${f.box.contained ? "$LOOM_OUT" : out}/report.json`, problems);
    f.live.prompt(input);
    const result = await f.box.run({
      work: mine, out, secrets: login, timeoutMs: config.limits.minutesPerRun * 60_000,
      argv: agent.argv({ usd: most, model: config.model, contained: f.box.contained, out }),
      input, onLine: (line) => agent.events(line).forEach((e) => f.live.agent(e)),
    });
    writeFileSync(join(folder, `round-${round}.log`), `${result.out}\n${result.err}`);
    const outcome = agent.read(result);
    // A run that was stopped can't say what it used, so it counts as everything it was allowed.
    const cost = result.timedOut ? { usd: most, tokens: 0 } : outcome.usage;
    spend.add(key, cost);
    used.usd += cost.usd;
    used.tokens += cost.tokens;

    if (result.timedOut) throw new NeedsOwner(`${agent.name} was still working after ${config.limits.minutesPerRun} minutes, so it was stopped. The ticket may be too big.`);
    if (outcome.failure) {
      const { kind, message } = outcome.failure;
      if (kind === "login") throw new Stop(`${agent.name} could not sign in: ${message}\n${f.box.ownLogin ? `Start ${agent.name} once in a terminal and sign in. Then run loom again.` : agent.loginHelp}`);
      if (kind === "limit") throw new Later(`${agent.name} is at its usage limit: ${message}`);
      if (kind === "budget") throw new NeedsOwner(`${agent.name} used the $${most.toFixed(2)} it was allowed before it finished.`);
      throw new NeedsOwner(`${agent.name} stopped with an error: ${message}`);
    }

    report = readReport(readFromBox(join(out, "report.json")));
    if (report?.status === "blocked") throw new NeedsOwner(`${agent.name} asks:\n\n${report.question || report.summary || "It is blocked but did not say why."}`);

    const packed = await f.box.run({ work: mine, out, timeoutMs: 60_000, argv: ["sh", "-c", 'git status --porcelain > "$LOOM_OUT/left" && git bundle create -q "$LOOM_OUT/work.bundle" HEAD'] });
    const head = packed.ok ? await project.receive(join(out, "work.bundle"), ticket.number, base) : null;
    if (!head) { problems = ["The work could not be read from Git. Make sure it is committed on the current branch."]; continue; }

    f.live.step("check");
    f.live.diff(await project.diff(base, head));
    problems = await inspect(project, config, base, head);
    const left = readFromBox(join(out, "left"));
    if (left !== "") problems.unshift(`Some changes are not committed. Commit what belongs to the ticket and remove the rest:\n${tail(left ?? "", 1500)}`);
    if (!report) problems.push("There is no report. Write it as described above.");
    if (problems.length) continue;

    say("running every check in a clean copy");
    const { checks, problems: found } = await verify({ box: f.box, project, config, folder: clean, live: f.live }, base, head, acceptance);
    problems = found;
    if (problems.length) continue;

    say("handing over the work");
    f.live.step("hand over");
    const sealed = await project.seal(base, head, `${ticket.title} (#${ticket.number})`);
    const branch = `ticket/${ticket.number}-${randomBytes(3).toString("hex")}`;
    await project.push(sealed, branch);
    const url = await f.tracker.openPull({
      title: `${ticket.title} (#${ticket.number})`, head: branch, base: config.base,
      body: pullText(ticket, report!, { agent: agent.name, checks, round, used, head: sealed, tests: changedTests(await project.changes(base, head)) }),
    });
    rmSync(mine, { recursive: true, force: true });
    return url;
  }
  throw new NeedsOwner(`It is still not right after ${config.limits.fixRounds} rounds of fixes:\n\n${problems.map((p) => `- ${p.split("\n").slice(0, 2).join(" ")}`).join("\n")}`);
}

const changedTests = (changes: { status: string; path: string }[]) => changes.filter((c) => c.status === "M" && /test|spec/i.test(c.path)).map((c) => c.path);

export function pullText(ticket: Ticket, report: Report, x: { agent: string; checks: Check[]; round: number; used: Usage; head: string; tests: string[] }): string {
  const list = (items: string[]) => items.map((i) => `- ${i}`).join("\n");
  return [
    `Ticket: #${ticket.number}`,
    `\n${quiet(report.summary || "The agent gave no summary.")}`,
    `\n## Checked on \`${x.head.slice(0, 10)}\`\n`,
    list(x.checks.map((c) => `Passed: ${quiet(c.name)}`)),
    ...(x.tests.length ? ["\n## Look at these: existing tests were changed\n", list(x.tests.map((t) => `\`${t}\``))] : []),
    ...(report.notChecked.length ? ["\n## Not checked, according to the agent\n", list(report.notChecked.map(quiet))] : []),
    `\nBuilt by ${x.agent}${x.round ? ` with ${x.round} round(s) of fixes` : ""}. About $${x.used.usd.toFixed(2)} and ${x.used.tokens.toLocaleString("en-US")} tokens.`,
    "No other agent has reviewed this yet.",
  ].join("\n");
}
