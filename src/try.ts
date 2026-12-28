// Makes a small example project with one ticket that is ready to build: a folder on this computer,
// and with --github also a private repo with the ticket as an issue.
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { github } from "./github.ts";
import { gitHubName, protect, publish, repoExists, startFolder } from "./make.ts";
import { Stop } from "./system.ts";

const EXAMPLES = join(import.meta.dirname, "..", "examples");

export async function makeTryout(folder: string, onGitHub: boolean): Promise<void> {
  const dir = resolve(folder);
  const name = basename(dir);
  const example = existsSync(join(EXAMPLES, name)) ? name : "tryout";
  if (existsSync(dir)) throw new Stop(`${dir} already exists. Name another folder: loom try <folder>`);
  const repo = onGitHub ? await newRepo(name) : null;
  await startFolder(join(EXAMPLES, example), dir);
  if (!repo) {
    console.log(`Made ${dir}\n\nThe ticket is in tickets/1.md. To build it:\n\n  cd ${folder}\n  loom run`);
    return;
  }

  const url = `https://github.com/${repo}`;
  try {
    await publish(dir, repo);
    const tracker = github(repo);
    await tracker.prepare();
    for (const file of readdirSync(join(dir, "tickets")).sort((a, b) => parseInt(a) - parseInt(b))) {
      const [title = "", ...body] = readFileSync(join(dir, "tickets", file), "utf8").split("\n");
      const number = await tracker.create(title.replace(/^#\s*/, ""), body.join("\n").replace(/^status:.*$/m, "").trim());
      await tracker.move(await tracker.ticket(number), "ready");
    }
    rmSync(join(dir, "tickets"), { recursive: true });
  } catch (e) {
    throw new Stop(`${url} is not finished: ${(e as Error).message}\nTo start over, delete that repo on GitHub, if it is there, and the folder ${dir}.`);
  }
  const guarded = await protect(repo);
  console.log(`Made the private repo ${url}\nand a copy of it in ${dir}`);
  if (!guarded) console.log("\nGitHub did not accept the merge rules. Private repos need GitHub Pro for them. The checks still run on every pull request, but nothing stops you from merging one that fails.");
  console.log(`\nThe ticket: ${url}/issues/1\n\nTo build it:\n\n  cd ${folder}\n  loom run\n  loom watch`);
}

/** Checks everything that could go wrong before anything is made, then asks. */
async function newRepo(name: string): Promise<string> {
  if (!/^[\w.-]+$/.test(name)) throw new Stop("A repo's name can only have letters, digits, dots and dashes.");
  const repo = `${await gitHubName()}/${name}`;
  if (await repoExists(repo)) throw new Stop(`${repo} already exists on GitHub. Use another name.`);
  if (!process.stdin.isTTY) throw new Stop("Run this yourself in a terminal: it creates a repo on your GitHub.");
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const yes = /^y(es)?$/i.test((await ask.question(`Create the private repo ${repo} on GitHub, with one ticket that is ready to build? (y/n) `)).trim());
  ask.close();
  if (!yes) throw new Stop("Nothing was made.");
  return repo;
}
