// What has to be true before a ticket's work may leave this computer.
// Each gate returns the problems it found, in words the next agent can act on.
import { rmSync } from "node:fs";
import type { Box } from "./box.ts";
import type { Config } from "./config.ts";
import type { Recorder } from "./live.ts";
import type { Project } from "./project.ts";
import { NeedsOwner, tail } from "./system.ts";

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const TEST_FOLDER = /(^|\/)(tests?|__tests__)\//;
const SECRET = new RegExp([
  "-----BEGIN [A-Z ]*PRIVATE KEY-----", "\\bAKIA[0-9A-Z]{16}\\b", "\\bgh[pousr]_[A-Za-z0-9]{36}", "\\bgithub_pat_[A-Za-z0-9_]{50}",
  "\\bsk-ant-[A-Za-z0-9_-]{20}", "\\bsk-proj-[A-Za-z0-9_-]{20}", "\\bxox[abprs]-[A-Za-z0-9-]{10}", "\\b[rs]k_live_[A-Za-z0-9]{16}", "\\bpostgres(ql)?://[^\\s:/]+:[^\\s@]{8,}@(?!localhost|127\\.)",
].join("|"));
const LOOSENED = /\b(describe|it|test|suite)\s*\.\s*(skip|only|todo)\b|\{\s*(skip|todo)\s*:|\bx(it|describe)\s*\(|@ts-(nocheck|ignore)|eslint-disable/;

export const inspectSecrets = (text: string): boolean => SECRET.test(text);

const list = (paths: string[]) => paths.map((p) => `- ${p}`).join("\n");
const quote = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
const covers = (rule: string, path: string) => (rule.endsWith("/") ? path.startsWith(rule) : path === rule);

/** Looks at the work without running any of it. */
export async function inspect(project: Project, config: Config, base: string, head: string): Promise<string[]> {
  if (base === head) return ["Nothing was committed. Build what the ticket asks for and commit it."];
  if ((await project.addedLines(base, head)).some((l) => SECRET.test(l))) {
    throw new NeedsOwner("The work contains something that looks like a password or key, so nothing was pushed.");
  }
  const changes = await project.changes(base, head);
  const problems: string[] = [];

  const offLimits = changes.filter((c) => config.protected.some((rule) => covers(rule, c.path))).map((c) => c.path);
  if (offLimits.length) problems.push(`These files are off limits. Put them back as they were on the branch "start":\n${list(offLimits)}`);

  const isTest = (path: string) => TEST_FILE.test(path) || TEST_FOLDER.test(path);
  const deleted = changes.filter((c) => c.status === "D" && isTest(c.path) && !offLimits.includes(c.path)).map((c) => c.path);
  if (deleted.length) problems.push(`Tests were deleted or renamed. Bring them back:\n${list(deleted)}`);

  const tests = changes.filter((c) => c.status !== "D" && isTest(c.path)).map((c) => c.path);
  if (tests.length && (await project.addedLines(base, head, ...tests)).some((l) => LOOSENED.test(l))) {
    problems.push("A test is skipped, or its errors are silenced. Remove that and make the test pass.");
  }
  if (!newTests(changes, config).length) problems.push("There is no new or changed test for this work. Add one that fails without it.");

  const scripts = async (commit: string) => (JSON.parse((await project.file(commit, "package.json")) ?? "{}") as { scripts?: Record<string, string> }).scripts ?? {};
  if (changes.some((c) => c.path === "package.json")) {
    let after: Record<string, string>;
    try { after = await scripts(head); } catch { return [...problems, "package.json is not valid JSON."]; }
    const before = await scripts(base);
    const changed = Object.keys(before).filter((k) => before[k] !== after[k]);
    const automatic = Object.keys(after).filter((k) => !(k in before) && /^(pre|post|install$|prepare$)/.test(k));
    if (changed.length) problems.push(`These scripts in package.json run the checks, so they may not change: ${changed.join(", ")}`);
    if (automatic.length) problems.push(`Remove these scripts from package.json. They would run by themselves during the checks: ${automatic.join(", ")}`);
  }
  return problems;
}

/** Whether the project still works after a merge. Only needed when the result differs from what was checked before. */
export async function recheck({ box, project, config, folder }: Omit<Ground, "live">, head: string, acceptance: string[]): Promise<string[]> {
  const problems: string[] = [];
  try {
    await project.checkout(head, folder);
    for (const command of [config.install, config.test.replace("{files}", acceptance.map(quote).join(" ")), ...config.checks]) {
      await project.restore(head, folder);
      const r = await box.run({ work: folder, argv: ["sh", "-c", command], timeoutMs: 15 * 60_000 });
      if (!r.ok) problems.push(`This fails: ${command}\n\n${tail(`${r.out}\n${r.err}`, 1500)}`);
    }
    return problems;
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

const newTests = (changes: { status: string; path: string }[], config: Config): string[] =>
  changes.filter((c) => c.status !== "D" && TEST_FILE.test(c.path) && !config.protected.some((rule) => covers(rule, c.path))).map((c) => c.path);

const OLD = "the new tests fail without the change";
export interface Check { name: string; ok: boolean }
export interface Ground { box: Box; project: Project; config: Config; folder: string; live: Recorder }

/** Runs the work in fresh containers that hold no secrets, never in the folder the agent used. */
export async function verify({ box, project, config, folder, live }: Ground, base: string, head: string, acceptance: string[]): Promise<{ checks: Check[]; problems: string[] }> {
  const checks: Check[] = [];
  const problems: string[] = [];
  const shell = (command: string) => box.run({ work: folder, argv: ["sh", "-c", command], timeoutMs: 15 * 60_000 });
  const step = async (name: string, command: string) => {
    // Code from the last step could have changed the files, so every step starts from the real ones.
    await project.restore(head, folder);
    const over = live.check(name);
    const r = await shell(command);
    over(r.ok);
    checks.push({ name, ok: r.ok });
    if (!r.ok) problems.push(`This fails: ${name}\nCommand: ${command}\n\n${tail(`${r.out}\n${r.err}${r.timedOut ? "\nIt was stopped after 15 minutes." : ""}`)}`);
    return r.ok;
  };
  try {
    await project.checkout(head, folder);
    if (!(await step("install", config.install))) return { checks, problems };
    await step("the ticket's pass/fail test", config.test.replace("{files}", acceptance.map(quote).join(" ")));
    for (const command of config.checks) await step(command, command);
    if (problems.length) return { checks, problems };

    // The builder's own tests have to fail on the code as it was before.
    const over = live.check(OLD);
    await project.checkout(base, folder);
    const files = newTests(await project.changes(base, head), config);
    await shell(config.install);
    const useless: string[] = [];
    for (const file of files) {
      await project.restore(base, folder);
      await project.restore(head, folder, [file]);
      if ((await shell(config.test.replace("{files}", quote(file)))).ok) useless.push(file);
    }
    over(!useless.length);
    checks.push({ name: OLD, ok: !useless.length });
    if (useless.length) problems.push(`These tests also pass on the old code, so they prove nothing about this change:\n${list(useless)}`);
    return { checks, problems };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
