# Loom

You talk to loom. Loom talks to the coding agents. This is stage 1: one agent at a time, on your own computer.

## Start

You need Node 22.18 or later, Git, and Claude Code, signed in. In this folder:

    npm link     # makes the command "loom" available
    cd ~
    loom

Now you are in a conversation that stays open until you type `/exit`:

1. Type an idea, however short. Loom asks what it is missing and suggests an answer to every question. `yes` takes all suggestions.
2. Loom recommends a tech stack and says why, and why not the others.
3. Loom shows a plan with tickets. Say what to change, or say where it should go: a new private GitHub repo, or only this computer.
4. One agent writes a pass/fail test for every ticket. Loom checks that each one fails on the code as it is now.
5. Loom makes the project and the tickets, and starts building in the background. You can go on talking.
6. Loom tells you when something is ready. Merge it, and the next ticket starts by itself.

`/link` works on a repo you already have: pick one from the list, or paste its link. Loom clones it, finds its checks, and asks what should change. It works on a branch called `develop`, which it makes if there is none. `main` is yours. When the repo is still empty, your new project goes in there. Loom asks before it reads a private repo, because the AI tool you connected then sees its code. `/help` shows the other commands.

## GitHub

Loom asks for GitHub only when something needs it, or when you type `/login`. It shows a link and a short code, and you approve on GitHub's page. GitHub's own tool `gh` does this and keeps the sign-in in your Mac's Keychain. If `gh` is missing, loom offers to install it.

- `gh` gets access to **all** your repos; GitHub has no smaller choice for it. Loom only changes the one you link.
- Commits, issues and pull requests are under your name. The one file that names loom is `loom.json`, its settings.
- `/logout` disconnects it, also for other programs that use `gh`.

**What it can start by itself:** websites without a server, and terminal programs. For anything with logins or a database, make a repo with the basics first and link it. Linked projects have to be JavaScript or TypeScript.

To undo `npm link`: `npm unlink -g loom`. Loom keeps its own files in `~/.loom`.

## Try one ready-made ticket

    loom try          # makes a tiny project in loom-tryout, with one ticket
    cd loom-tryout
    loom doctor       # is everything in place?
    loom run
    loom watch

## Try it with GitHub

You have to be signed in: start `loom` once and type `/login`.

    loom try tic-tac-toe --github  # asks first, then makes a private repo with one issue
    cd tic-tac-toe
    loom run
    loom watch

The finished work is a pull request into `develop`. To play it before you merge: `gh pr checkout <number>`, `npm install`, `npm run dev`. After you merge, loom closes the issue the next time it looks.

## While it runs

`loom run` gives your terminal back at once, and keeps going when you close it. On a Mac you get a notification when a ticket is finished or needs you.

- `loom watch` is the live screen: the pipeline, who is doing what, and the agent's messages, tool calls and changes. Keys: 1 to 4 for the views, arrows to scroll, `s` to stop loom, `q` to close only the screen.
- `loom status` is the same in a few lines.
- `loom stop` stops it. The unfinished ticket starts over next time.
- `loom run --here` keeps it in your terminal. `loom run --keep-looking` waits for new tickets.

## What happens to a ticket

1. Loom takes tickets marked `status: ready` whose "Waits for" tickets are done.
2. An agent builds it in a copy of the project.
3. Loom looks at the result without running it: committed, no protected file changed, no test deleted or skipped, no check switched off, nothing that looks like a key.
4. In a second, clean copy, loom runs the ticket's own pass/fail test and every check. The agent's new tests also have to fail on the old code.
5. If something is wrong, a new agent gets the list of problems, up to 3 times.
6. The finished work becomes a branch in your project, with a report. Loom never merges.

If an agent has a question or loom gives up, the ticket says `status: needs you` and why. Write your answer in the ticket, set it back to `ready`, and run loom again.

## Writing a ticket

`tickets/2.md`, with a title, `status: ready`, and what has to be true when it is done. Its pass/fail test goes in `acceptance/2.test.ts`, committed on the base branch. Agents may not change that test.

## Settings

`loom.json` in the project, committed. `{}` is enough. The defaults are in `src/config.ts`.

## Limits of this stage

- **Without Docker, nothing walls an agent off from your files.** It works in a copy, without your GitHub sign-in or the keys in your terminal, and Claude Code's own "auto" mode blocks risky actions. That is a guard, not a wall.
- Nobody reviews the work except you.
- One ticket at a time. A ticket that was cut off starts over.
- Spending is the tool's own estimate. What an agent used before you stopped it is not counted.

`--docker` is written, but only tested with a stand-in.

## Working on loom

`npm install`, then `npm run check`. Each rule has a test that plants the mistake it has to catch. To add another coding tool, write an adapter like `src/agents/claude.ts` and list it in `src/agents/index.ts`.
