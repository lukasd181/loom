// Where agents and their code run. `docker` is a new container each time, thrown away afterwards.
// `local` runs directly on this computer: easy to try, but it does not wall anything off.
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { Stop, run, stopRuns, type Result } from "./system.ts";

export interface BoxRun {
  /** Folder that becomes the container's working folder. */
  work: string;
  /** Second folder, for handing things back. Its path is in $LOOM_OUT. */
  out?: string;
  argv: string[];
  input?: string;
  /** Names of environment variables to pass in. Their values never appear in the command line. */
  secrets?: string[];
  timeoutMs: number;
  onLine?: (line: string) => void;
}
export interface Box {
  /** True when the box itself limits what runs in it. */
  contained: boolean;
  /** True when tools can use the sign-in they already have on this computer. */
  ownLogin: boolean;
  prepare(): Promise<void>;
  run(r: BoxRun): Promise<Result>;
}

export const IMAGE = "loom-box:1";
const FOLDER = join(import.meta.dirname, "..", "box");

export function dockerArgs(r: BoxRun, name: string, user: string): string[] {
  return [
    "docker", "run", "--rm", "--interactive", "--init", "--name", name,
    "--user", user,
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--memory", "4g", "--pids-limit", "1024",
    "--volume", `${r.work}:/work`, "--workdir", "/work",
    ...(r.out ? ["--volume", `${r.out}:/loom`, "--env", "LOOM_OUT=/loom"] : []),
    "--env", "HOME=/tmp/home", "--env", "CI=true",
    "--env", "GIT_AUTHOR_NAME=Loom agent", "--env", "GIT_AUTHOR_EMAIL=loom-agent@localhost",
    "--env", "GIT_COMMITTER_NAME=Loom agent", "--env", "GIT_COMMITTER_EMAIL=loom-agent@localhost",
    "--env", "GIT_CONFIG_COUNT=1", "--env", "GIT_CONFIG_KEY_0=safe.directory", "--env", "GIT_CONFIG_VALUE_0=*",
    ...(r.secrets ?? []).flatMap((s) => ["--env", s]),
    IMAGE, ...r.argv,
  ];
}

const live = new Set<string>();
export async function stopBoxes(): Promise<void> {
  stopRuns();
  await Promise.all([...live].map((name) => run(["docker", "kill", name])));
}

export const docker: Box = {
  contained: true,
  ownLogin: false,
  async prepare() {
    if (!(await run(["docker", "info"])).ok) throw new Stop("Docker is not running. Start it and try again.");
    if ((await run(["docker", "image", "inspect", IMAGE])).ok) return;
    console.log("Preparing the container that agents work in. This happens once and takes a few minutes.");
    const built = await run(["docker", "build", "--build-arg", `UID=${process.getuid!()}`, "--tag", IMAGE, FOLDER]);
    if (!built.ok) throw new Stop(`The container could not be built:\n${built.err.slice(-2000)}`);
  },
  async run(r) {
    const name = `loom-${randomBytes(6).toString("hex")}`;
    live.add(name);
    try {
      return await run(dockerArgs(r, name, `${process.getuid!()}:${process.getgid!()}`), {
        input: r.input, timeoutMs: r.timeoutMs, onLine: r.onLine, onTimeout: () => void run(["docker", "kill", name]),
      });
    } finally { live.delete(name); }
  },
};

/** The terminal's settings, without keys and without a way to use the owner's GitHub sign-in by accident. */
export function localEnv(r: BoxRun, from: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(from).filter(([k]) => !/TOKEN|SECRET|PASSWORD|API_?KEY|PRIVATE_?KEY|CREDENTIAL|^SSH_|^GIT_|^CLAUDE|^NODE_TEST/i.test(k)));
  // Checks run code the agent wrote and need no sign-in, so they get an empty home folder. The agent's tool needs the real one.
  const home = r.out ? {} : { HOME: join(dirname(r.work), "home"), npm_config_cache: from.npm_config_cache ?? join(from.HOME ?? "", ".npm") };
  return {
    ...env, ...home, CI: "true",
    GH_TOKEN: "agents-cannot-use-github", GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "false",
    GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "", GIT_CONFIG_KEY_1: "commit.gpgsign", GIT_CONFIG_VALUE_1: "false",
    GIT_AUTHOR_NAME: "Loom agent", GIT_AUTHOR_EMAIL: "loom-agent@localhost", GIT_COMMITTER_NAME: "Loom agent", GIT_COMMITTER_EMAIL: "loom-agent@localhost",
    ...(r.out ? { LOOM_OUT: r.out } : {}),
    ...Object.fromEntries((r.secrets ?? []).map((s) => [s, from[s]])),
  };
}

export const local: Box = {
  contained: false,
  ownLogin: true,
  async prepare() {},
  run(r) {
    const env = localEnv(r, process.env);
    if (!r.out) mkdirSync(env.HOME!, { recursive: true });
    return run(r.argv, { cwd: r.work, env, input: r.input, timeoutMs: r.timeoutMs, onLine: r.onLine });
  },
};
