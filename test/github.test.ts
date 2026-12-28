// From an empty GitHub account to an open pull request, on the web example. docker, gh and claude are stand-ins.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const LOOM = join(import.meta.dirname, "..", "bin", "loom");
const root = realpathSync(mkdtempSync(join(tmpdir(), "loom-gh-")));
after(() => rmSync(root, { recursive: true, force: true }));
const p = (...x: string[]) => join(root, ...x);
const GAME = readFileSync(join(import.meta.dirname, "game.txt"), "utf8");
const TEST = `import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import App from "./App.tsx";
afterEach(cleanup);
test("X moves first", () => { render(<App />); fireEvent.click(screen.getByRole("button", { name: "Square 5" })); expect(screen.getByRole("status").textContent).toBe("O's turn"); });
`;

test("loom try --github, then loom run: a private repo, an issue, and a pull request into develop", { skip: spawnSync("script", ["--version"]).status !== 0 }, () => {
  const { NODE_TEST_CONTEXT: _, ...rest } = process.env;
  const env: NodeJS.ProcessEnv = {
    ...rest, HOME: root, PATH: `${join(import.meta.dirname, "stand-ins")}:${process.env.PATH}`, PLAN: p("plan"), CALLS: p("calls"), GITHUB: p("github"),
    npm_config_cache: rest.npm_config_cache ?? join(tmpdir(), "loom-npm-cache"),
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${p("remote.git")}.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/me/tic-tac-toe.git",
  };
  execFileSync("git", ["init", "-q", "--bare", p("remote.git")]);
  writeFileSync(p("github"), JSON.stringify({ labels: [], pulls: [], issues: [] }));
  writeFileSync(p("plan"), JSON.stringify([{ write: { "src/App.tsx": GAME, "src/App.move.test.tsx": TEST } }]));
  const loom = (cwd: string, ...a: string[]) => { const r = spawnSync(process.execPath, [LOOM, ...a], { cwd, env, encoding: "utf8" }); return { code: r.status, text: r.stdout + r.stderr }; };

  assert.match(loom(root, "try", "tic-tac-toe", "--github").text, /Run this yourself in a terminal/);
  assert.ok(!existsSync(p("tic-tac-toe")), "nothing is made without a person saying yes");
  const asked = spawnSync("script", ["-qec", `${process.execPath} ${LOOM} try tic-tac-toe --github`, "/dev/null"], { cwd: root, env, input: "y\n", encoding: "utf8" });
  assert.match(asked.stdout, /Made the private repo https:\/\/github\.com\/me\/tic-tac-toe[\s\S]*need GitHub Pro[\s\S]*issues\/1/);
  const db = () => JSON.parse(readFileSync(p("github"), "utf8")) as { made: string[]; pulls: { base: string; body: string; title: string }[]; issues: { title: string; body: string; labels: { name: string }[] }[] };
  assert.deepEqual(db().made, ["me/tic-tac-toe", "--private"]);
  assert.match(db().issues[0]!.title, /^Two people can play/);
  assert.doesNotMatch(db().issues[0]!.body, /^status:/m);

  const r = loom(p("tic-tac-toe"), "run", "--here");
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /merged: https:\/\/github\.com/, r.text);
  assert.equal(db().pulls[0]!.base, "develop");
  assert.match(db().pulls[0]!.body, /Passed: the ticket's pass\/fail test[\s\S]*Passed: npm run check[\s\S]*Passed: the new tests fail/);
  assert.deepEqual(db().issues[0]!.labels, []);
  assert.equal(db().pulls[1]!.base, "main", "the release waits for the owner");
});
