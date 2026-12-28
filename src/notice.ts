// What happened on GitHub that loom didn't do itself. Runs about every 30 seconds.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { LABELS, type Tracker } from "./github.ts";
import { Numbers } from "./numbers.ts";
import { workPath } from "./project.ts";

interface Seen { issues: number[]; pulls: number[] }

/** Settles what follows by itself, and returns what the owner should hear about, once. */
export async function notice(home: string, tracker: Tracker): Promise<string[]> {
  await tracker.tidy();
  const recent = await tracker.recent();
  if (!recent) return [];
  const { issues, pulls } = recent;
  const file = workPath(home, tracker.repo, "seen.json");
  let seen: Seen | null = null;
  try { seen = JSON.parse(readFileSync(file, "utf8")) as Seen; } catch { /* the first look */ }
  const news: string[] = [];
  const isOpen = (n: number) => issues.some((i) => i.number === n);

  for (const { number, title, labels } of issues) {
    if (!labels.includes(LABELS.review[0])) continue;
    const mine = pulls.filter((p) => p.head.startsWith(`ticket/${number}-`));
    if (mine.some((p) => p.merged)) { await tracker.close(await tracker.ticket(number)); continue; }
    if (!mine.length || mine.some((p) => p.open)) continue;
    const ticket = await tracker.ticket(number);
    await tracker.comment(ticket, "The pull request was closed without merging it.\n\nTo try again, write here what should be different and set the label to `ready`. If this isn't needed any more, close the ticket.");
    await tracker.move(ticket, "owner");
    news.push(`You closed the pull request for #${number} ${title}. What should be different? Write it in the ticket and set it to ready, or close the ticket.`);
  }

  // An issue that was split into tickets is done when all of them are.
  for (const f of new Numbers(home).all(tracker.repo)) {
    if (f.kind !== "planned" || !f.from || !isOpen(f.from) || f.numbers.some(isOpen)) continue;
    const ticket = await tracker.ticket(f.from);
    await tracker.comment(ticket, `Done with ${f.numbers.map((n) => `#${n}`).join(", ")}.`);
    await tracker.close(ticket);
    news.push(`Everything for #${f.from} ${ticket.title} is finished, so it is closed.`);
  }

  const ours = new Set<string>(Object.values(LABELS).map(([name]) => name));
  const fresh = issues.filter((i) => !i.byLoom && !i.labels.some((l) => ours.has(l)));
  const released = pulls.filter((p) => p.merged && p.head === "develop" && p.base !== "develop");
  if (seen) {
    for (const i of fresh) if (!seen.issues.includes(i.number)) news.push(`New issue #${i.number} by ${i.by}: ${i.title}. To plan it: /issue ${i.number}`);
    for (const p of released) if (!seen.pulls.includes(p.number)) news.push(`The release is merged into ${p.base}.`);
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ issues: [...new Set([...(seen?.issues ?? []), ...issues.map((i) => i.number)])], pulls: [...new Set([...(seen?.pulls ?? []), ...released.map((p) => p.number)])] } satisfies Seen));
  return news;
}
