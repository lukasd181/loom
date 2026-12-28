// The live screen. It only looks: closing it does not touch the running loom.
import { emitKeypressEvents } from "node:readline";
import { readDiff, readEvents, readLog, readState, type Board } from "./live.ts";
import { draw, type View } from "./screen.ts";
import { Spend } from "./spend.ts";

export interface Look { home: string; running: () => boolean; board?: () => Promise<Board> }

export async function look({ home, running, board }: Look, screen: Pick<View, "cols" | "rows" | "tab" | "scroll" | "color" | "asking">): Promise<View> {
  const day = new Spend(home).day();
  const state = readState(home);
  // Tickets kept in files are read fresh, because the owner may have just answered one.
  if (state && board) Object.assign(state, await board());
  return { ...screen, state, running: running(), events: readEvents(home), diff: readDiff(home), log: readLog(home), usdToday: day.usd, tokensToday: day.tokens, now: Date.now() };
}

export function watch(at: Look, stop: () => Promise<void>): Promise<void> {
  const { stdin, stdout } = process;
  let [tab, scroll, asking] = [0, 0, undefined as string | undefined];
  return new Promise((done) => {
    let drawing = false;
    const show = async () => {
      if (drawing) return;
      drawing = true;
      try {
        const lines = draw(await look(at, { cols: stdout.columns || 80, rows: stdout.rows || 24, tab, scroll, color: !process.env.NO_COLOR, asking }));
        stdout.write(`\x1b[H${lines.map((l) => `${l}\x1b[K`).join("\n")}\x1b[J`);
      } finally { drawing = false; }
    };
    const close = () => {
      clearInterval(timer);
      stdin.setRawMode(false).pause();
      stdin.removeAllListeners("keypress");
      stdout.write("\x1b[?25h\x1b[?1049l");
      done();
    };
    stdout.write("\x1b[?1049h\x1b[?25l");
    emitKeypressEvents(stdin);
    stdin.setRawMode(true).resume();
    stdin.on("keypress", (text: string | undefined, key: { name?: string; ctrl?: boolean }) => {
      if (key.ctrl && key.name === "c") { close(); return; }
      if (asking) {
        const yes = text === "y";
        asking = yes ? " Stopping..." : undefined;
        if (yes) void stop().then(() => { asking = undefined; void show(); });
      } else if (text === "q" || key.name === "escape") { close(); return; }
      else if (text && /^[1-4]$/.test(text)) [tab, scroll] = [Number(text) - 1, 0];
      else if (key.name === "tab") [tab, scroll] = [(tab + 1) % 4, 0];
      else if (key.name === "up") scroll += 1;
      else if (key.name === "down") scroll = Math.max(0, scroll - 1);
      else if (key.name === "pageup") scroll += 10;
      else if (key.name === "pagedown") scroll = Math.max(0, scroll - 10);
      else if (text === "s" && at.running()) asking = " Stop loom? The ticket it is working on starts over next time. (y/n)";
      void show();
    });
    stdout.on("resize", () => void show());
    const timer = setInterval(() => void show(), 1000);
    void show();
  });
}
