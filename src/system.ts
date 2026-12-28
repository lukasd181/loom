// Running programs, and the errors loom raises on purpose.
import { spawn } from "node:child_process";

/** Something the owner has to fix before loom can work at all. Shown without a stack trace. */
export class Stop extends Error {}
/** This ticket needs the owner. Loom sets it aside. */
export class NeedsOwner extends Error {}
/** Nothing is wrong with the ticket. Try again later. */
export class Later extends Error {}

export interface Result { ok: boolean; out: string; err: string; timedOut: boolean }
export interface RunOptions { cwd?: string; env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number; onTimeout?: () => void; /** Called for each full line the program prints. */ onLine?: (line: string) => void; onErrLine?: (line: string) => void }

const MOST = 20_000_000;

// Each program gets its own group, so that stopping it also stops whatever it started.
const live = new Set<number>();
function stopGroup(pid: number): void { try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ } }
export const stopRuns = (): void => live.forEach(stopGroup);

export function run(argv: string[], { cwd, env, input, timeoutMs, onTimeout, onLine, onErrLine }: RunOptions = {}): Promise<Result> {
  return new Promise((done) => {
    const child = spawn(argv[0]!, argv.slice(1), { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const { pid } = child;
    if (pid) live.add(pid);
    let out = "";
    let err = "";
    let rest = "";
    let errRest = "";
    let timedOut = false;
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => { timedOut = true; onTimeout?.(); if (pid) stopGroup(pid); }, timeoutMs);
    const finish = (code: number | null) => { clearTimeout(timer); if (pid) { live.delete(pid); stopGroup(pid); } done({ ok: code === 0 && !timedOut, out, err, timedOut }); };
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      if (out.length < MOST) out += d;
      if (!onLine) return;
      const lines = (rest + d).split("\n");
      rest = lines.pop()!;
      lines.forEach(onLine);
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => { if (err.length < MOST) err += d;
      if (!onErrLine) return;
      const lines = (errRest + d).split("\n");
      errRest = lines.pop()!;
      lines.forEach(onErrLine);
    });
    child.stdin.on("error", () => {}); // the program may stop before it has read everything
    child.on("error", (e) => { err += e.message; finish(-1); });
    child.on("close", finish);
    child.stdin.end(input ?? "");
  });
}

/** The terminal's settings without anything that could be billed by use or open an account. */
export const withoutKeys = (from: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(from).filter(([k]) => !/TOKEN|SECRET|PASSWORD|API_?KEY|PRIVATE_?KEY|CREDENTIAL/i.test(k)));

export async function must(argv: string[], options?: RunOptions): Promise<string> {
  const r = await run(argv, options);
  if (!r.ok) throw new Stop(`${argv.slice(0, 3).join(" ")} failed: ${(r.err || r.out).trim().slice(-600)}`);
  return r.out.trim();
}

export const tail = (text: string, most = 6000): string => (text.length > most ? `...\n${text.slice(-most)}` : text).trim();
