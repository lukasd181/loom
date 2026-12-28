// Signing in to GitHub from inside loom. GitHub's own tool "gh" does it and keeps the sign-in:
// the owner opens a link, types a short code, and approves on GitHub's page. Loom never sees a password.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Stop, must, run } from "./system.ts";

export interface Desk {
  say(text: string): void;
  ask(question: string): Promise<boolean>;
  /** Shows that something slow is going on. `note` prints above that line. */
  slow<T>(what: string, work: (note: (text: string) => void) => Promise<T>): Promise<T>;
}
const PAGE = "https://github.com/login/device";
const HOST = ["--hostname", "github.com"];
const has = async (program: string) => (await run([program, "--version"])).ok;

/** Loom's own folder for gh, for when it isn't installed. */
export const useOwnTools = (home: string): void => { process.env.PATH = `${process.env.PATH}${delimiter}${join(home, "bin")}`; };

async function install(home: string, desk: Desk): Promise<void> {
  const mac = process.platform === "darwin";
  if (!mac) throw new Stop("Signing in needs GitHub's own tool, gh. Install it from https://cli.github.com and try again.");
  const brew = await has("brew");
  if (!(await desk.ask(`Signing in needs GitHub's own tool, "gh", and it isn't on this computer. Install it${brew ? " with Homebrew" : ` from github.com/cli/cli into ${join(home, "bin")}`}?`))) throw new Stop("Nothing was installed. Without it loom can only work on this computer.");
  await desk.slow("installing gh", async () => {
    if (brew) { await must(["brew", "install", "gh"]); return; }
    const get = async (url: string) => { const r = await fetch(url); if (!r.ok) throw new Stop(`${url} can't be downloaded (${r.status}).`); return r; };
    const base = "https://github.com/cli/cli/releases";
    const version = (await get(`${base}/latest`)).url.match(/\/tag\/v(\d+\.\d+\.\d+)$/)?.[1];
    if (!version) throw new Stop("The newest version of gh can't be found. Install it from https://cli.github.com");
    const name = `gh_${version}_macOS_${process.arch === "arm64" ? "arm64" : "amd64"}`;
    const from = `${base}/download/v${version}`;
    const [zip, sums] = await Promise.all([get(`${from}/${name}.zip`).then((r) => r.arrayBuffer()), get(`${from}/gh_${version}_checksums.txt`).then((r) => r.text())]);
    const sum = createHash("sha256").update(Buffer.from(zip)).digest("hex");
    if (!sums.split("\n").some((l) => l.trim() === `${sum}  ${name}.zip`)) throw new Stop("The download doesn't match GitHub's checksum, so it was not installed.");
    const dir = mkdtempSync(join(tmpdir(), "loom-gh-"));
    try {
      writeFileSync(join(dir, "gh.zip"), Buffer.from(zip));
      await must(["unzip", "-q", join(dir, "gh.zip"), "-d", dir]);
      mkdirSync(join(home, "bin"), { recursive: true, mode: 0o700 });
      copyFileSync(join(dir, name, "bin", "gh"), join(home, "bin", "gh"));
      chmodSync(join(home, "bin", "gh"), 0o755);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  if (!(await has("gh"))) throw new Stop("gh was installed, but doesn't start. Try to install it from https://cli.github.com");
}

async function approve(desk: Desk, argv: string[]): Promise<void> {
  const r = await desk.slow("waiting for you to approve on GitHub", (note) => {
    let code = "";
    return run(argv, {
      timeoutMs: 16 * 60_000,
      onErrLine: (line) => {
        const seen = line.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/)?.[0];
        if (seen && !code) {
          code = seen;
          const mac = process.platform === "darwin";
          if (mac) { const p = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] }).on("error", () => {}); p.stdin.on("error", () => {}); p.stdin.end(code); }
          note(`\n  Connect your GitHub account:\n\n    Open  ${PAGE}\n    Code  ${code}${mac ? "   (already copied, just paste it)" : ""}\n`);
          if (process.stdout.isTTY) spawn(mac ? "open" : "xdg-open", [PAGE], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
        }
      },
    });
  });
  if (r.timedOut) throw new Stop("The code was not used in time. Type /login for a new one.");
  if (!r.ok) throw new Stop(`GitHub did not accept the sign-in: ${(r.err || r.out).trim().split("\n").at(-1) || "no reason given"}\nType /login to try again.`);
}

export interface Account { name: string; fresh: boolean }
/** Makes sure the owner is signed in, and says as who. */
export async function signIn(home: string, desk: Desk): Promise<Account> {
  if (!(await has("gh"))) await install(home, desk);
  let status = await run(["gh", "auth", "status", ...HOST]);
  let fresh = false;
  if (!status.ok) {
    await approve(desk, ["gh", "auth", "login", ...HOST, "--git-protocol", "https", "--web", "--scopes", "workflow"]);
    status = await run(["gh", "auth", "status", ...HOST]);
    fresh = true;
  }
  const scopes = `${status.out}${status.err}`.match(/Token scopes:.*/)?.[0];
  if (scopes && !scopes.includes("workflow")) {
    desk.say("  GitHub has to allow one more thing: adding automatic checks to a repo.");
    await approve(desk, ["gh", "auth", "refresh", ...HOST, "--scopes", "workflow"]);
  }
  return { name: await must(["gh", "api", "user", "--jq", ".login"]), fresh };
}

export async function signOut(desk: Desk): Promise<string> {
  const who = (await has("gh")) ? await run(["gh", "api", "user", "--jq", ".login"]) : null;
  if (!who?.ok) return "You are not signed in.";
  const name = who.out.trim();
  if (!(await desk.ask(`Sign out ${name}? Other programs on this computer that use gh are signed out too.`))) return "You are still signed in.";
  await must(["gh", "auth", "logout", ...HOST, "--user", name]);
  return `Signed out ${name}.`;
}

export interface Repo { full_name: string; private: boolean; pushed_at: string | null }
export async function newestRepos(): Promise<Repo[]> {
  return JSON.parse(await must(["gh", "api", "user/repos?sort=pushed&per_page=10"])) as Repo[];
}
