// One ticket, from "ready" to an open pull request. The order of the steps is this file, not an instruction to an agent.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent, Usage } from "./agents/index.ts";
import type { Box } from "./box.ts";
import { readConfig, type Config } from "./config.ts";
import { inspect, recheck, verify, type Check } from "./gates.ts";
import type { Feedback, Ticket, Tracker } from "./github.ts";
import type { Recorder } from "./live.ts";
import { Numbers } from "./numbers.ts";
import { Project, readFromBox, workPath } from "./project.ts";
import { asProblem, review, type Review } from "./review.ts";
import { risks } from "./risk.ts";
import { Spend } from "./spend.ts";
import { Later, NeedsOwner, Stop, tail } from "./system.ts";
import { Crew } from "./team.ts";

export interface Factory { tracker: Tracker; box: Box; home: string; url: string; live: Recorder }
interface Report { status: "done" | "blocked" | "answer"; reply: string; summary: string; question: string; notChecked: string[] }

const PROMPT = readFileSync(join(import.meta.dirname, "..", "prompts", "build.md"), "utf8");
const words = (x: unknown): string => (typeof x === "string" ? x.trim() : "");

/** Text an agent wrote must not call anyone or point at other tickets once it is on GitHub. */
export const quiet = (text: string): string => text.replace(/[@#](?=\w)/g, "$&\u200b").replaceAll("<!--", "&lt;!--").slice(0, 5000);

export function readReport(text: string | null): Report | null {
  try {
    const r = JSON.parse(text ?? "") as Record<string, unknown>;
    if (r.status !== "done" && r.status !== "blocked" && r.status !== "answer") return null;
    return { status: r.status, reply: words(r.reply), summary: words(r.summary), question: words(r.question), notChecked: Array.isArray(r.notChecked) ? r.notChecked.map(words).filter(Boolean) : [] };
  } catch { return null; }
}

export const commitRule = (commits: boolean): string => (commits ? "Commit everything. Leave nothing uncommitted." : "Leave your changes in the folder and remove anything that doesn't belong. They are committed for you, so don't use git to commit.");

export function promptFor(ticket: Ticket, config: Config, acceptance: string[], report: string, problems: string[], commits = true, said: string[] = []): string {
  const rules = Object.entries({
    CHECKS: [config.test.replace("{files}", acceptance.join(" ")), ...config.checks].map((c) => `   - \`${c}\``).join("\n"),
    ACCEPTANCE: acceptance.join("`, `"),
    PROTECTED: config.protected.map((p) => `\`${p}\``).join(", "),
    REPORT: report,
    COMMIT: commitRule(commits),
  }).reduce((text, [key, value]) => text.replaceAll(`{{${key}}}`, () => value), PROMPT);
  return [
    rules,
    `\n# Ticket ${ticket.number}: ${ticket.title}\n\n${ticket.body}`,
    ...(ticket.comments.length ? [`\n# What the owner added\n\n${ticket.comments.join("\n\n")}`] : []),
    ...(said.length ? [
      "\n# What the owner wrote about this pull request\n\nThe ticket is built already, and that work is on this branch. The owner looked at it and wrote:",
      ...said.map((x) => `\n---\n${x}\n---`),
      "\nDo what they ask and nothing else. When they want something different from what the ticket says, they are right. Add or change a test for it. When they only ask something, change nothing and write this report instead:\n\n    { \"status\": \"answer\", \"reply\": \"Your answer, in 1 to 5 plain sentences\" }",
    ] : []),
    ...(problems.length ? [
      "\n# Earlier work\n\nSomeone already worked on this ticket, and their commits are on this branch. It is not ready. Look at what is there, then fix the cause of every point below.",
      ...problems.map((p, i) => `\n## Problem ${i + 1}\n\n${p}`),
    ] : []),
  ].join("\n");
}

function loginFor(agent: Agent, box: Box): string[] {
  const name = agent.login.find((n) => process.env[n]);
  if (!name && (box.ownLogin || !agent.login.length)) return [];
  if (!name) throw new Stop(`${agent.name} is not signed in for loom. ${agent.loginHelp}`);
  return [name];
}

interface Done { how: "merged" | "review"; text: string; by: string; reviewer: string; rounds: number; tokens: number; files: string[]; reply?: string }

/** Builds one ticket. Whatever happens, its label on GitHub says where it ended up. */
export async function buildTicket(f: Factory, number: number): Promise<"merged" | "review" | "owner" | "later"> {
  const ticket = await f.tracker.ticket(number);
  if (!ticket.open) throw new Stop(`Ticket ${number} is closed.`);
  const startedAt = Date.now();
  const numbers = new Numbers(f.home);
  f.live.begin(number, ticket.title);
  await f.tracker.move(ticket, "working");
  try {
    const { how, text, ...facts } = await work(f, ticket);
    await (how === "merged" ? f.tracker.close(ticket) : f.tracker.move(ticket, "review"));
    f.live.say(`${how === "merged" ? "merged" : "ready for you to look at"}: ${text}`);
    f.live.finish(how, text);
    numbers.add({ kind: "ticket", repo: f.tracker.repo, number, title: ticket.title, how, startedAt, ...facts });
    return how;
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
    numbers.add({ kind: "ticket", repo: f.tracker.repo, number, title: ticket.title, how: "owner", startedAt, by: "", reviewer: "", rounds: 0, tokens: 0, files: [] });
    return "owner";
  }
}

/** Deals with what the owner wrote about a pull request. The ticket keeps its label, so a stop here never builds it twice. */
export async function reworkTicket(f: Factory, said: Feedback): Promise<"review" | "owner" | "later"> {
  const ticket = await f.tracker.ticket(said.ticket);
  f.live.begin(ticket.number, ticket.title);
  f.live.say(`working on your comment: ${said.said.at(-1)!.split("\n").at(-1)!.slice(0, 100)}`);
  try {
    const { text, reply = "" } = await work(f, ticket, said);
    await f.tracker.reply(said, reply);
    f.live.say(`answered your comment: ${text}`);
    f.live.finish("review", text);
    new Numbers(f.home).add({ kind: "changed", repo: f.tracker.repo, number: ticket.number });
    return "review";
  } catch (e) {
    if (e instanceof Later || e instanceof Stop) {
      f.live.finish("later", e.message);
      if (e instanceof Stop) throw e;
      f.live.say(`put back for later: ${e.message}`);
      return "later";
    }
    const why = e instanceof NeedsOwner ? e.message : `Something went wrong: ${(e as Error).message}`;
    await f.tracker.reply(said, `This did not work, and the pull request is as it was.\n\n${quiet(why)}`);
    f.live.say(`needs you: ${why.split("\n")[0]}`);
    f.live.finish("owner", why);
    return "owner";
  }
}

async function work(f: Factory, ticket: Ticket, again?: Feedback): Promise<Done> {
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
  const tip = await project.commit(config.base);
  if (!tip) throw new Stop(`${repo} has no branch called ${config.base}.`);
  const from = again ? await project.commit(again.branch) : tip;
  if (!from) throw new NeedsOwner(`The branch ${again!.branch} is gone.`);
  // Work on a pull request is judged as a whole, from where its branch began.
  const base = again ? await project.git("merge-base", tip, from) : tip;

  if (!again) for (const other of ticket.waitsFor) if ((await f.tracker.ticket(other)).open) throw new Later(`it waits for ticket ${other}`);
  const acceptance = (await project.files(base, "acceptance")).filter((p) => new RegExp(`^acceptance/${ticket.number}[.-].*test\\.[cm]?[jt]sx?$|^acceptance/${ticket.number}/.*\\.test\\.[cm]?[jt]sx?$`).test(p));
  if (!acceptance.length && (await project.git("for-each-ref", "--format=%(refname)", "refs/remote/ticket/")).includes("/ticket/tests-")) throw new Later(`its pass/fail test is not on ${config.base} yet. Merge the pull request with the tests`);
  if (!acceptance.length) throw new NeedsOwner(`This ticket has no pass/fail test. Add one on ${config.base}, named like acceptance/${ticket.number}.test.ts.`);

  await f.box.prepare();
  const crew = new Crew(f.home);
  const wanted = config.agent === "auto" ? {} : { wanted: config.agent };
  const key = `${repo}#${ticket.number}${again ? ` ${again.until}` : ""}`;
  const spend = new Spend(f.home);
  const folder = workPath(f.home, repo, `ticket-${ticket.number}`);
  const [mine, out, clean, reading] = [join(folder, "work"), join(folder, "out"), join(folder, "check"), join(folder, "review")];
  await project.checkout(from, mine, "work");

  const used: Usage = { usd: 0, tokens: 0 };
  const rounds = config.limits.fixRounds;
  let problems: string[] = [];
  for (let round = 0; round <= rounds; round++) {
    const { agent, model: everyday } = crew.first("build", wanted);
    // What the everyday model didn't fix twice goes to the strongest one.
    const model = (config.agent === agent.id && config.model) || (round >= 2 ? agent.models.strong : everyday);
    say(round ? `${agent.name} fixes ${problems.length} problem(s), round ${round} of ${rounds}` : `building with ${agent.name}`);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });

    const most = spend.allowance(key, config.limits);
    f.live.step("build", { agent: agent.name, round: round + 1, rounds: rounds + 1, allowed: most });
    const input = promptFor(ticket, config, acceptance, `${f.box.contained ? "$LOOM_OUT" : out}/report.json`, problems, agent.commits, again?.said);
    f.live.prompt(input);
    const result = await f.box.run({
      work: mine, out, secrets: loginFor(agent, f.box), timeoutMs: config.limits.minutesPerRun * 60_000,
      argv: agent.argv({ usd: most, ...(model ? { model } : {}), contained: f.box.contained, out }),
      input, onLine: (line) => agent.events(line).forEach((e) => f.live.agent(e)),
    });
    writeFileSync(join(folder, `round-${round}.log`), `${result.out}\n${result.err}`);
    const outcome = agent.read(result);
    // A run that was stopped can't say what it used, so it counts as everything it was allowed.
    const cost = result.timedOut ? { usd: most, tokens: 0 } : outcome.usage;
    spend.add(key, cost, agent.id);
    used.usd += cost.usd;
    used.tokens += cost.tokens;

    if (result.timedOut) throw new NeedsOwner(`${agent.name} was still working after ${config.limits.minutesPerRun} minutes, so it was stopped. The ticket may be too big.`);
    if (outcome.failure) {
      const { kind, message } = outcome.failure;
      if (kind === "login") throw new Stop(`${agent.name} could not sign in: ${message}\n${agent.loginHelp}`);
      if (kind === "limit") {
        const back = new Date(crew.limit(agent.id, message)).toTimeString().slice(0, 5);
        crew.first("build", wanted); // waits when nobody else is left
        say(`${agent.name} is at its limit until about ${back}. Another tool takes over`);
        const cutOff = "The agent before you was cut off in the middle. Look at what is there and finish the ticket.";
        if (!problems.includes(cutOff)) problems.push(cutOff);
        round--;
        continue;
      }
      if (kind === "budget") throw new NeedsOwner(`${agent.name} used the $${most.toFixed(2)} it was allowed before it finished.`);
      throw new NeedsOwner(`${agent.name} stopped with an error: ${message}`);
    }

    const report = readReport(readFromBox(join(out, "report.json")));
    if (report?.status === "blocked") throw new NeedsOwner(`${agent.name} asks:\n\n${report.question || report.summary || "It is blocked but did not say why."}`);

    const commit = agent.commits ? "" : "git add -A && { git diff --cached --quiet || git commit -q -m work; } && ";
    const packed = await f.box.run({ work: mine, out, timeoutMs: 60_000, argv: ["sh", "-c", `${commit}git status --porcelain > "$LOOM_OUT/left" && git bundle create -q "$LOOM_OUT/work.bundle" HEAD`] });
    const head = packed.ok ? await project.receive(join(out, "work.bundle"), ticket.number, base) : null;
    if (!head) { problems = ["The work could not be read from Git. Make sure it is committed on the current branch."]; continue; }

    if (again && report && head === from && readFromBox(join(out, "left")) === "") {
      return { how: "review", text: `${again.pull.text}\nAnswered your question`, by: agent.name, reviewer: "", rounds: round + 1, tokens: used.tokens, files: [], reply: quiet(report.reply || report.summary) };
    }

    f.live.step("check");
    const diff = await project.diff(base, head);
    f.live.diff(diff);
    problems = await inspect(project, config, base, head);
    const left = readFromBox(join(out, "left"));
    if (left !== "") problems.unshift(`Some changes are not committed. Commit what belongs to the ticket and remove the rest:\n${tail(left ?? "", 1500)}`);
    if (!report) problems.push("There is no report. Write it as described above.");
    if (problems.length) continue;

    say("running every check in a clean copy");
    const { checks, problems: found } = await verify({ box: f.box, project, config, folder: clean, live: f.live }, base, head, acceptance);
    problems = found;
    if (problems.length) continue;

    f.live.step("review");
    const holds: string[] = [];
    let seen: Review | null = null;
    try {
      await project.checkout(head, reading);
      say("a fresh agent reviews it");
      seen = await review({ box: f.box, home: f.home, folder: reading }, { ticket: again ? { ...ticket, body: `${ticket.body}\n\n**The owner asked for this later, and it comes before the rest:**\n\n${again.said.join("\n\n")}` } : ticket, diff, wrote: agent.id, key });
    } catch (e) {
      // Good work isn't thrown away because nobody can review it now. It waits for the owner instead.
      if (!(e instanceof Later || e instanceof Stop)) throw e;
      holds.push(`nobody could review it: ${e.message}`);
    } finally { rmSync(reading, { recursive: true, force: true }); }
    const must = seen?.findings.filter((x) => x.must) ?? [];
    if (seen) say(`${seen.by}: ${must.length ? `${must.length} thing(s) to fix` : "nothing that has to be fixed"}`);
    if (must.length && round < rounds) { problems = must.map(asProblem); continue; }
    if (must.length) holds.push("the reviewer still finds something wrong");
    if (seen?.hold) holds.push(`the reviewer wants you to decide: ${quiet(seen.hold)}`);

    const changes = await project.changes(base, head);
    holds.unshift(...risks({
      changes, held: new Numbers(f.home).held(repo), lines: await project.lines(base, head, changes.map((c) => c.path)),
      packages: await Promise.all([project.file(base, "package.json"), project.file(head, "package.json")]) as [string | null, string | null],
    }));

    say("handing over the work");
    f.live.step("hand over");
    const title = `${ticket.title} (#${ticket.number})`;
    if (again) {
      await project.push(await project.seal(from, head, `Changes after review (#${ticket.number})`), again.branch);
      const reply = [quiet(report!.summary), ...(seen ? [`Checked again: ${checks.length} checks pass. Review by ${seen.by}: ${quiet(seen.say)}`] : []), ...(holds.length ? [`This is still yours to decide, because of: ${holds.join("; ")}.`] : [])].join("\n\n");
      return { how: "review", text: `${again.pull.text}\nChanged after your comment`, by: agent.name, reviewer: seen?.by ?? "", rounds: round + 1, tokens: used.tokens, files: [], reply };
    }
    const sealed = await project.seal(base, head, title);
    const branch = `ticket/${ticket.number}-${randomBytes(3).toString("hex")}`;
    await project.push(sealed, branch);
    const pull = await f.tracker.openPull({
      title, head: branch, base: config.base,
      body: pullText(ticket, report!, { agent: agent.name, checks, round, used, head: sealed, tests: changedTests(changes), review: seen, holds }),
    });
    rmSync(mine, { recursive: true, force: true });
    const facts = { by: agent.name, reviewer: seen?.by ?? "", rounds: round + 1, tokens: used.tokens, files: changes.map((c) => c.path).filter((p) => !/\.(test|spec)\./.test(p)) };
    const wait = (why: string): Done => ({ how: "review", text: `${pull.text}${why ? `\nWaits for you: ${why}` : ""}`, ...facts });

    // Nothing gets into main without the owner, whatever loom.json says.
    if (config.merge === "never" || /^(main|master)$/.test(config.base)) return wait("");
    if (holds.length) return wait(holds.join("; "));
    try {
      const ci = await f.tracker.checks(sealed, (await project.files(sealed, ".github/workflows")).length > 0);
      if (ci === "fail") return wait("GitHub's own checks failed or didn't finish");
      const merged = await f.tracker.merge(pull, sealed, config.base);
      if (!merged) return wait("it could not be merged by itself, probably because something else changed too");
      await project.update();
      if ((await project.tree(merged)) !== (await project.tree(sealed))) {
        say(`checking ${config.base} again, because it had other changes too`);
        const broken = await recheck({ box: f.box, project, config, folder: clean }, merged, acceptance);
        if (broken.length) {
          await f.tracker.undo(merged, config.base, project, `Undo "${title}"`);
          throw new NeedsOwner(`It works by itself, but ${config.base} broke when it was merged, so the merge was undone:\n\n${broken.join("\n\n")}`);
        }
      }
    } catch (e) {
      // The pull request is there already, so building the ticket again would only make a second one.
      if (e instanceof NeedsOwner) throw e;
      return wait(`merging it did not work: ${(e as Error).message}`);
    }
    return { how: "merged", text: `${pull.text}${new Numbers(f.home).show(repo) ? "\nPlease look at this one yourself. It is one of the few that loom shows you to keep it honest." : ""}`, ...facts };
  }
  throw new NeedsOwner(`It is still not right after ${rounds} rounds of fixes:\n\n${problems.map((p) => `- ${p.split("\n").slice(0, 2).join(" ")}`).join("\n")}`);
}

const changedTests = (changes: { status: string; path: string }[]) => changes.filter((c) => c.status === "M" && /test|spec/i.test(c.path)).map((c) => c.path);

export function pullText(ticket: Ticket, report: Report, x: { agent: string; checks: Check[]; round: number; used: Usage; head: string; tests: string[]; review: Review | null; holds: string[] }): string {
  const list = (items: string[]) => items.map((i) => `- ${i}`).join("\n");
  const rest = x.review?.findings ?? [];
  return [
    ...(x.holds.length ? [`**Waits for a decision:** ${x.holds.join("; ")}\n`] : []),
    `Ticket: #${ticket.number}`,
    `\n${quiet(report.summary || "The agent gave no summary.")}`,
    `\n## Checked on \`${x.head.slice(0, 10)}\`\n`,
    list(x.checks.map((c) => `Passed: ${quiet(c.name)}`)),
    ...(x.tests.length ? ["\n## Look at these: existing tests were changed\n", list(x.tests.map((t) => `\`${t}\``))] : []),
    ...(report.notChecked.length ? ["\n## Not checked, according to the agent\n", list(report.notChecked.map(quiet))] : []),
    `\nBuilt by ${x.agent}${x.round ? ` with ${x.round} round(s) of fixes` : ""}. About $${x.used.usd.toFixed(2)} and ${x.used.tokens.toLocaleString("en-US")} tokens.`,
    x.review ? `\n## Review by ${x.review.by}\n\n${quiet(x.review.say)}` : "\nNobody has reviewed this yet.",
    ...(rest.length ? [`\n${list(rest.map((r) => `${r.must ? "**Has to be fixed** " : ""}${r.where ? `\`${r.where.replaceAll("`", "")}\`: ` : ""}${quiet(r.problem)}`))}`] : []),
  ].join("\n");
}
