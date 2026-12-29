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
6. Another agent reviews every ticket. Loom merges safe ones into `develop` and goes on with the next. Risky ones wait for you.
7. When everything is merged, loom opens a pull request into `main`. Only you merge that.

`/link` works on a repo you already have: pick one from the list, or paste its link. Loom clones it, finds its checks, and asks what should change. It works on a branch called `develop`, which it makes if there is none. `main` is yours. When the repo is still empty, your new project goes in there. Loom asks before it reads a private repo, because the AI tool you connected then sees its code. `/help` shows the other commands.

Loom keeps ideas that you haven't built yet. It never goes on with one by itself: `/resume` brings one back, `/new` starts another.

## Your AI team

The first time, loom looks for the AI tools on your computer (Claude Code and Codex) and asks what you pay for them. Then it divides the work:

- The strongest model plans, writes the tests and reviews. The tool with the most room left builds.
- The one that built a ticket never reviews it. With tools from two companies, the other company's reviews. With one, a fresh session does.
- When one is at its limit, another takes over. When all are, loom waits.
- Loom only uses subscriptions, never an API key that is paid by use.

`/team` shows who does what. `/team codex` adds a tool, `/team codex 20` sets what you pay, `/team codex off` removes it, `/team build codex` puts it on a job, `/team auto` lets loom decide again.

## What waits for you

Loom's program decides this from the changed files, not an agent: logins and access, money, personal data, deleting data, how data is stored, new or changed libraries, changed tests, and how the project is built or checked. It looks for words such as "password" or "price", so it sometimes holds something harmless. The reviewer can hold a ticket too, but it can't let one through.

- After a merge, loom checks `develop` again when it had other changes too, and undoes the merge if something broke.
- The first ticket loom merges in a project, and every tenth after that, comes with a request to look at it yourself.
- `/bad 4 the button does nothing` reports a problem with a ticket loom merged. From then on, changes to the same files wait for you.
- `"merge": "never"` in `loom.json` means you merge everything.
- `/numbers` shows whether loom saves you time.

## What loom sees on GitHub

It looks about every 30 seconds while it builds, and about every minute while you talk to it.

- **You write on a ticket's pull request:** loom changes that same pull request, or answers when it was a question. It hears only you, in the conversation, on a line of code, or in a review. A 👀 shows that it heard you. It finishes the ticket it is working on first.
- **You close a ticket's pull request without merging:** the ticket goes to `needs you`, and loom asks what should be different.
- **You merge the release, or a new issue appears:** loom tells you. It never builds a new issue by itself. `/issue 12` plans one.
- **You ask loom something:** it reads the open issues, pull requests, checks and latest comments first. `/github` shows you the same. What strangers write in a public repo is left out.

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
5. A fresh agent that can only read reviews the work.
6. If something is wrong, an agent gets the list of problems, up to 3 times. From the second time on, that is the strongest model.
7. The finished work becomes a pull request, or a branch in your folder without GitHub. Loom merges it into `develop` when it is safe. It never merges into `main`.

If an agent has a question or loom gives up, the ticket says `status: needs you` and why. Write your answer in the ticket, set it back to `ready`, and run loom again.

## Writing a ticket

`tickets/2.md`, with a title, `status: ready`, and what has to be true when it is done. Its pass/fail test goes in `acceptance/2.test.ts`, committed on the base branch. Agents may not change that test.

## Settings

`loom.json` in the project, committed. `{}` is enough. The defaults are in `src/config.ts`.

## Limits of this stage

- **Without Docker, nothing walls an agent off from your files.** It works in a copy, without your GitHub sign-in or the keys in your terminal, and Claude Code's own "auto" mode blocks risky actions. That is a guard, not a wall.
- Passing tests and a review don't prove that a screen looks right. An agent that tries it in a real browser comes next.
- One ticket at a time. A ticket that was cut off starts over.
- Spending is Claude Code's own estimate. Codex reports tokens but no cost, so the daily limit in dollars doesn't cover it. What an agent used before you stopped it is not counted.

`--docker` is written, but only tested with a stand-in.

## Working on loom

`npm install`, then `npm run check`. Each rule has a test that plants the mistake it has to catch. To add another coding tool, write an adapter like `src/agents/claude.ts` and list it in `src/agents/index.ts`.
