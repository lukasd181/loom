// Loom's own copy of a project's Git history. Work comes in from a box as a bundle file
// and is only ever read as data: no Git command here runs inside a folder an agent could change.
import { constants, existsSync, mkdirSync, openSync, closeSync, fstatSync, readFileSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { must, run, NeedsOwner } from "./system.ts";

/** Git settings that put a commit under the owner's name: from Git, else from GitHub. */
export async function asOwner(dir = "."): Promise<string[]> {
  const read = async (key: string) => (await run(["git", "-C", dir, "config", "--get", key])).out.trim();
  let [name, email] = await Promise.all([read("user.name"), read("user.email")]);
  if (!name || !email) {
    const r = await run(["gh", "api", "user"], { timeoutMs: 20_000 });
    let on: { login?: string; id?: number; name?: string } = {};
    try { on = JSON.parse(r.out) as typeof on; } catch { /* not signed in */ }
    const login = on.login ?? userInfo().username;
    name ||= on.name ?? login;
    email ||= on.id ? `${on.id}+${login}@users.noreply.github.com` : `${login}@localhost`;
  }
  return ["-c", `user.name=${name}`, "-c", `user.email=${email}`];
}

export interface Change { status: string; path: string }

/** Reads a file that came out of a box. Never follows a link, which could point anywhere on this computer. */
export function readFromBox(path: string, most = 200_000): string | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const s = fstatSync(fd);
    return s.isFile() && s.size <= most ? readFileSync(fd, "utf8") : null;
  } finally { closeSync(fd); }
}

export class Project {
  readonly dir: string;
  readonly url: string;
  constructor(dir: string, url: string) { this.dir = dir; this.url = url; }

  private argv(...args: string[]): string[] {
    return ["git", "-c", "core.hooksPath=/dev/null", "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "--git-dir", this.dir, ...args];
  }
  git(...args: string[]): Promise<string> { return must(this.argv(...args)); }

  async update(): Promise<void> {
    if (!existsSync(this.dir)) {
      mkdirSync(dirname(this.dir), { recursive: true });
      await must(["git", "init", "-q", "--bare", this.dir]);
    }
    await this.git("fetch", "-q", "--prune", "--no-tags", this.url, "+refs/heads/*:refs/remote/*");
  }
  async commit(branch: string): Promise<string | null> {
    const r = await run(this.argv("rev-parse", "-q", "--verify", `refs/remote/${branch}^{commit}`));
    return r.ok ? r.out.trim() : null;
  }
  async file(commit: string, path: string): Promise<string | null> {
    const r = await run(this.argv("show", `${commit}:${path}`));
    return r.ok ? r.out : null;
  }
  async files(commit: string, folder: string): Promise<string[]> {
    return (await this.git("ls-tree", "-r", "-z", "--name-only", commit, "--", folder)).split("\0").filter(Boolean);
  }

  /** A fresh folder holding this commit, with no link back to GitHub. */
  async checkout(commit: string, to: string, branch?: string): Promise<void> {
    rmSync(to, { recursive: true, force: true });
    mkdirSync(dirname(to), { recursive: true });
    const git = ["git", "-c", "core.hooksPath=/dev/null", "-C", to];
    await must(["git", "init", "-q", "--template=", "-b", "base", to]);
    await this.git("update-ref", "refs/loom/export", commit);
    await must([...git, "fetch", "-q", "--no-tags", this.dir, "refs/loom/export:refs/heads/start"]);
    await must([...git, "checkout", "-q", ...(branch ? ["-b", branch, "start"] : ["--detach", "start"])]);
  }
  /** Puts files back as they are in a commit, whatever ran in that folder since. */
  async restore(commit: string, folder: string, paths: string[] = ["."]): Promise<void> {
    const index = `${this.dir}/loom-index`;
    rmSync(index, { force: true });
    await must(this.argv("--work-tree", folder, "checkout", "-q", "-f", commit, "--", ...paths), { cwd: folder, env: { ...process.env, GIT_INDEX_FILE: index } });
  }

  /** Takes in the work from a box. Returns its commit, or null when there is nothing usable. */
  async receive(bundle: string, ticket: number, base: string): Promise<string | null> {
    if (readFromBox(bundle, 500_000_000) === null) return null;
    const ref = `refs/loom/work-${ticket}`;
    if (!(await run(this.argv("-c", "fetch.fsckObjects=true", "fetch", "-q", "--no-tags", bundle, `+HEAD:${ref}`))).ok) return null;
    const head = await this.git("rev-parse", ref);
    if (!(await run(this.argv("merge-base", "--is-ancestor", base, head))).ok) throw new NeedsOwner("The agent rewrote the project's history, so its work was not used.");
    return head;
  }
  async changes(base: string, head: string): Promise<Change[]> {
    const parts = (await this.git("diff", "--name-status", "--no-renames", "-z", base, head)).split("\0").filter(Boolean);
    return Array.from({ length: parts.length / 2 }, (_, i) => ({ status: parts[i * 2]!, path: parts[i * 2 + 1]! }));
  }
  diff(base: string, head: string): Promise<string> { return this.git("diff", "--no-color", "--no-ext-diff", "--no-textconv", base, head); }
  /** Added and removed lines of each file. */
  async lines(base: string, head: string, paths: string[]): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    for (const path of paths) {
      const text = await this.git("diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--text", base, head, "--", `:(literal)${path}`);
      out[path] = text.split("\n").filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l)).map((l) => l.slice(1));
    }
    return out;
  }
  tree(commit: string): Promise<string> { return this.git("rev-parse", `${commit}^{tree}`); }
  /** A commit that puts everything back to how it was before `merged`. */
  async undo(merged: string, message: string): Promise<string> {
    return must(["git", ...(await asOwner()), "--git-dir", this.dir, "commit-tree", `${merged}^1^{tree}`, "-p", merged, "-m", message]);
  }
  /** Every line added in any commit on the way, by file. */
  async addedLines(base: string, head: string, ...paths: string[]): Promise<string[]> {
    const text = await this.git("log", "-p", "--no-color", "--no-ext-diff", "--no-textconv", "--text", `${base}..${head}`, ...(paths.length ? ["--", ...paths] : []));
    return text.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++ ")).map((l) => l.slice(1));
  }
  /** The finished work as one commit by the owner. */
  async seal(base: string, head: string, message: string): Promise<string> {
    return must(["git", ...(await asOwner()), "--git-dir", this.dir, "commit-tree", `${head}^{tree}`, "-p", base, "-m", message]);
  }
  async push(head: string, branch: string): Promise<void> {
    await this.git("push", "-q", this.url, `${head}:refs/heads/${branch}`);
  }
}

export const workPath = (home: string, repo: string, ...rest: string[]): string => join(home, "projects", repo.replace("/", "__"), ...rest);
