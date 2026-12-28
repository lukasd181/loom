// Tickets as Markdown files in the project's tickets/ folder, for running loom without GitHub.
// tickets/7.md: a title on the first line, a line "status: ready", then what the ticket asks for.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LABELS, waitsFor, type State, type Ticket, type Tracker } from "./github.ts";
import { asOwner } from "./project.ts";
import { Stop, run } from "./system.ts";

const STATUS = /^status:[ \t]*(.*)$/m;
const NOTES = "\n## From loom\n";

export const hasTickets = (dir: string): boolean => existsSync(join(dir, "tickets"));

export function localTickets(dir: string): Tracker {
  const file = (n: number) => join(dir, "tickets", `${n}.md`);
  const read = (n: number): string => {
    if (!existsSync(file(n))) throw new Stop(`There is no ticket ${n}. Expected ${file(n)}`);
    return readFileSync(file(n), "utf8");
  };
  const status = (text: string) => text.match(STATUS)?.[1]?.trim() ?? "";
  const ticket = (number: number): Ticket => {
    const text = read(number);
    const [asked = "", ...notes] = text.split(NOTES);
    const body = asked.replace(/^#?[ \t]*.*\n?/, "").replace(STATUS, "").trim();
    return {
      number, title: asked.match(/^#?[ \t]*(.*)/)?.[1]?.trim() || `Ticket ${number}`, body, url: file(number),
      // What the owner typed under loom's last question is part of the ticket.
      comments: notes.length ? [`Questions from earlier, with the owner's answers:\n\n${notes.join("\n").trim()}`] : [],
      waitsFor: waitsFor(body), labels: [status(text)], open: status(text) !== "done",
    };
  };
  const numbers = () => readdirSync(join(dir, "tickets")).map((f) => Number(f.match(/^(\d+)\.md$/)?.[1])).filter((n) => n > 0);
  return {
    repo: `local/${dir.replaceAll(/[^\w.-]+/g, "-").replace(/^-/, "")}`,
    async prepare() {},
    async ticket(n) { return ticket(n); },
    async waiting(...states) {
      if (!hasTickets(dir)) return [];
      const wanted: string[] = states.map((s: State) => LABELS[s][0]);
      return numbers().filter((n) => wanted.includes(status(read(n)))).sort((a, b) => a - b);
    },
    async move({ number }, to) {
      const text = read(number);
      const line = `status: ${LABELS[to][0]}`;
      writeFileSync(file(number), STATUS.test(text) ? text.replace(STATUS, line) : text.replace(/^(.*)\n?/, `$1\n\n${line}\n`));
    },
    async comment({ number }, text) { writeFileSync(file(number), `${read(number).trimEnd()}\n${NOTES}\n${text}\n\nYour answer: \n`); },
    async create(title, body) {
      mkdirSync(join(dir, "tickets"), { recursive: true });
      const number = Math.max(0, ...numbers()) + 1;
      writeFileSync(file(number), `# ${title}\n\nstatus: new\n\n${body}\n`);
      return number;
    },
    async tidy() {
      if (!hasTickets(dir)) return;
      const merged = (await run(["git", "-C", dir, "for-each-ref", "--merged", "HEAD", "--format=%(refname:short)", "refs/heads/ticket/"])).out;
      for (const n of numbers()) {
        const text = read(n);
        if (status(text) === LABELS.review[0] && new RegExp(`^ticket/${n}-`, "m").test(merged)) writeFileSync(file(n), text.replace(STATUS, "status: done"));
      }
    },
    async recent() { return null; },
    async feedback() { return []; },
    async reply() {},
    async overview() { return hasTickets(dir) ? numbers().sort((a, b) => a - b).map((n) => `- ${n} ${ticket(n).title} [${status(read(n))}]`).join("\n") : "No tickets."; },
    async openPull({ body, head, base }) {
      const report = join("tickets", `${head.split("/")[1]}.result.md`);
      writeFileSync(join(dir, report), `${body}\n`);
      return { id: head, text: `branch ${head}\n       See it:   git diff ${base}...${head}\n       Report:   ${report}\n       Keep it:  git merge ${head}` };
    },
    async close({ number }) { writeFileSync(file(number), read(number).replace(STATUS, "status: done")); },
    async checks() { return "none"; },
    async merge({ id }, _, base) {
      // The owner's folder moves along, so only when they are on that branch and have nothing unsaved in it.
      const git = async (...a: string[]) => run(["git", ...(await asOwner(dir)), "-C", dir, ...a]);
      if ((await git("branch", "--show-current")).out.trim() !== base || (await git("status", "--porcelain")).out.trim()) return null;
      if (!(await git("merge", "-q", "--no-ff", "--no-edit", id)).ok) { await git("merge", "--abort"); return null; }
      return (await git("rev-parse", "HEAD")).out.trim();
    },
    async undo(merged) { const r = await run(["git", ...(await asOwner(dir)), "-C", dir, "revert", "--no-edit", "-m", "1", merged]); if (!r.ok) throw new Stop(`The merge ${merged.slice(0, 10)} could not be undone. Undo it with: git revert -m 1 ${merged.slice(0, 10)}`); },
    async release() { return null; },
  };
}
