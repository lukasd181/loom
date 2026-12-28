// loom.json, in the project's repo. Loom always reads it from the base branch,
// so an agent can't change the rules it is judged by.
import { Stop } from "./system.ts";

export interface Config {
  /** Branch that tickets start from and go into. */
  base: string;
  /** Name of the tool that builds in this project. "auto" leaves it to the owner's team. */
  agent: string;
  model?: string;
  install: string;
  /** All of these have to pass. */
  checks: string[];
  /** "safe": loom merges what isn't risky into the base branch. "never": the owner merges everything. */
  merge: "safe" | "never";
  /** Runs the test files named in {files}. */
  test: string;
  /** Files an agent may not touch. A name ending in / covers the whole folder. */
  protected: string[];
  limits: { fixRounds: number; minutesPerRun: number; usdPerTicket: number; usdPerDay: number };
}

export const DEFAULTS: Config = {
  base: "develop",
  agent: "auto",
  install: "npm ci --no-audit --no-fund",
  checks: ["npm run check"],
  merge: "safe",
  test: "node --test {files}",
  protected: ["acceptance/", ".github/", ".husky/", "loom.json", "tsconfig.json"],
  limits: { fixRounds: 3, minutesPerRun: 45, usdPerTicket: 10, usdPerDay: 30 },
};

export function readConfig(text: string): Config {
  let given: Partial<Config>;
  try { given = JSON.parse(text) as Partial<Config>; } catch (e) { throw new Stop(`loom.json is not valid JSON: ${(e as Error).message}`); }
  const unknown = [
    ...Object.keys(given).filter((k) => !(k in DEFAULTS) && k !== "model"),
    ...Object.keys(given.limits ?? {}).filter((k) => !(k in DEFAULTS.limits)).map((k) => `limits.${k}`),
  ];
  if (unknown.length) throw new Stop(`loom.json has settings loom does not know: ${unknown.join(", ")}`);
  const config: Config = { ...DEFAULTS, ...given, limits: { ...DEFAULTS.limits, ...given.limits } };
  // These hold the tests, the checks and the rules, so a project can add to the list but not shorten it.
  config.protected = [...new Set([...DEFAULTS.protected, ...(given.protected ?? [])])];
  if (config.merge !== "safe" && config.merge !== "never") throw new Stop('"merge" in loom.json is "safe" or "never".');
  if (!config.checks.length) throw new Stop("loom.json needs at least one check.");
  if (!config.test.includes("{files}")) throw new Stop('"test" in loom.json has to contain {files}.');
  for (const [name, value] of Object.entries(config.limits)) {
    if (typeof value !== "number" || !(value > 0)) throw new Stop(`limits.${name} in loom.json has to be a number above 0.`);
  }
  return config;
}
