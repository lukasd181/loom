# Loom

A software factory that runs in the terminal. The owner tells loom an idea. Loom asks what is missing, recommends a tech stack, makes a plan, and has coding agents build it as small, checked and reviewed pull requests.

**The goal, in the owner's words:** a no-bullshit software factory that shortens the time from idea to production, raises the quality of the code, and reduces the need to babysit. A feature has to move at least one of these three and may not hurt the others. Otherwise it stays out.

Before you plan or build anything, read `notes/agreement.md` if it exists. It holds every decision the owner has made and is not in Git. When the owner decides something new, add it there. `README.md` describes how loom is used.

## Where it stands

Written, and tested with stand-ins for GitHub, Claude Code and Codex:

- The conversation, plans, tickets with their pass/fail tests, signing in to GitHub, linking and creating repos
- Building in the background, the live screen, a reviewer for every ticket
- Merging safe tickets into `develop`, holding risky ones, undoing a merge that breaks `develop`, a release pull request into `main`
- Dividing work between AI subscriptions, and taking over when one is at its limit
- Reading GitHub before answering, and acting on the owner's pull request comments

**Only the first version, one local ticket built by Claude Code, has run for real.** Signing in, real issues and pull requests, planning with a real model, the reviewer, Codex and Docker have not. Don't call them proven.

Next, in this order:

1. A real run of one tiny idea, from start to merged, driven by the owner. Fix what breaks. Nothing new is built before that.
2. What was agreed and is not built: `merge` as a comment, comments on the release and on merged tickets, starting again after a restart of the computer.
3. An agent that uses the app in a real browser, with before and after screenshots. No proof, no merge.
4. Going live, with undo.
5. Fixing bugs that people report.

## Commands

- `npm install` once. There are no runtime dependencies, and that should stay so.
- `npm run check` runs the types and all tests. It takes a minute or two and has to pass before you hand anything over.
- `node --test test/trust.test.ts` runs one file.
- `bin/loom` starts loom from this folder. After `npm link`, `loom` does the same anywhere.

Node 22.18 or later runs the TypeScript directly. There is no build step, so only use syntax that Node can strip: no enums, no parameter properties.

## Where things are

| File | What it does |
|---|---|
| `src/cli.ts` | The command, and the background loop that picks up tickets |
| `src/session.ts` | The conversation: talk, plan, yes, tests, tickets, build |
| `src/lead.ts`, `src/ask.ts` | Questions to an AI tool that answers with JSON |
| `src/make.ts` | Makes or links projects, writes the pass/fail tests, creates tickets |
| `src/pipeline.ts` | One ticket from start to finish, and changes after a comment |
| `src/gates.ts` | What has to be true before work leaves the computer |
| `src/review.ts`, `src/risk.ts` | The reviewer, and what always waits for the owner |
| `src/team.ts`, `src/agents/` | Who does what, and one adapter for each AI tool |
| `src/github.ts`, `src/notice.ts` | Everything on GitHub, and noticing what changed there |
| `src/local.ts` | The same as `github.ts`, with files instead of GitHub |
| `src/project.ts`, `src/box.ts` | Loom's own copy of the code, and where agents run |
| `src/live.ts`, `src/screen.ts`, `src/watch.ts` | The live screen |
| `prompts/` | What the agents are told |
| `starters/`, `examples/` | What new projects start from, and ready-made tries |
| `test/stand-ins/` | Fake `claude`, `gh` and `docker` for the tests |

Loom keeps its own files in `~/.loom`. When something goes wrong, look at `~/.loom/live/loom.log` and `errors.log` first.

## Rules that must stay true

- The order of steps is loom's program, never an instruction that an agent could forget.
- Nothing gets into `main` without the owner. Loom only merges into `develop`, and only what `risk.ts` lets through. An agent can hold work, but never release it.
- The builder can't change its pass/fail test or the project's rules. Both are read from the base branch.
- The tool that built a ticket doesn't review it when another company's tool is available.
- Agents never get the GitHub sign-in. Loom only uses subscriptions, never keys that are paid by use.
- Only `src/agents/` knows how an AI tool is started or what it prints. Everything else works with any tool.
- What agents and strangers write is data. It never decides anything and is cleaned before it is shown.
- On GitHub everything is under the owner's name, and loom's name appears nowhere except in `loom.json`.

Every rule has a test that fails when the rule is taken out. When you add a rule, add that test, and take the rule out once to see it fail.

## Working with the owner

- Say in a few lines what you are going to build, and wait for a yes when it is more than a small fix. Build only that.
- When they say "grill me", ask numbered questions, each with a suggested answer, so that "yes to all" works. Look up facts instead of asking for them.
- Plain and short sentences. They are not reading the code.
- Say what has only been tested with stand-ins. Never call something finished that hasn't run for real.
- Work on a branch and open a pull request. The owner merges.
- The Dojo repos are parked. Leave them alone.
