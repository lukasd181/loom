// What agents used, by day and by ticket. The numbers are the tool's own estimate.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Usage } from "./agents/index.ts";
import type { Config } from "./config.ts";
import { Later, NeedsOwner } from "./system.ts";

type Book = Record<string, Usage>;
const today = () => new Date().toLocaleDateString("en-CA");

export class Spend {
  private readonly file: string;
  constructor(home: string) { this.file = join(home, "spend.json"); }
  private read(): Book { return existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as Book) : {}; }

  day(): Usage { return this.read()[today()] ?? { usd: 0, tokens: 0 }; }
  ticket(key: string): Usage { return this.read()[key] ?? { usd: 0, tokens: 0 }; }
  /** What one tool used today. */
  tool(id: string): Usage { return this.read()[`${today()} ${id}`] ?? { usd: 0, tokens: 0 }; }
  add(ticket: string, used: Usage, tool?: string): void {
    const book = this.read();
    for (const key of [today(), ticket, ...(tool ? [`${today()} ${tool}`] : [])]) {
      const before = book[key] ?? { usd: 0, tokens: 0 };
      book[key] = { usd: before.usd + used.usd, tokens: before.tokens + used.tokens };
    }
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(book, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }
  /** The most the next run may use. */
  allowance(ticket: string, { usdPerDay, usdPerTicket }: Config["limits"]): number {
    const day = usdPerDay - this.day().usd;
    if (day < 0.25) throw new Later(`Today's limit of $${usdPerDay} is used up.`);
    const left = usdPerTicket - this.ticket(ticket).usd;
    if (left < 0.25) throw new NeedsOwner(`This ticket used its limit of $${usdPerTicket}. Raise limits.usdPerTicket in loom.json to go on, or make the ticket smaller.`);
    return Math.min(day, left);
  }
}
