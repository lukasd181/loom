// Draws the dashboard as lines of text. It only reads what it is given, so it can be tested without a terminal.
import type { Event, Now, State, Step } from "./live.ts";

export const TABS = ["Prompts & messages", "Tool calls", "Git diff", "Raw log"] as const;
export interface View {
  state: State | null; running: boolean; events: Event[]; diff: string; log: string;
  usdToday: number; tokensToday: number; now: number;
  cols: number; rows: number; tab: number; scroll: number; color: boolean; asking?: string;
}

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u;
const NONE = /\p{Mn}|\p{Me}|\u200b|\u200d|\ufe0f/u;
const ANSI = /\x1b\[[0-9;]*m/g;
export const width = (text: string): number => { let n = 0; for (const c of text.replace(ANSI, "")) n += NONE.test(c) ? 0 : WIDE.test(c) ? 2 : 1; return n; };
/** Text from agents, tickets and files must not be able to control the terminal. */
export const clean = (text: string): string => text.replace(ANSI, "").replace(/\t/g, "  ").replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, " ");
/** Shortens text that may hold colors. */
export function cut(text: string, most: number): string {
  if (width(text) <= most) return text;
  if (most < 1) return "";
  let out = "";
  let n = 0;
  for (const part of text.split(/(\x1b\[[0-9;]*m)/)) {
    if (part.startsWith("\x1b")) { out += part; continue; }
    for (const c of part) { const w = width(c); if (n + w > most - 1) return `${out}…${out.includes("\x1b") ? "\x1b[0m" : ""}`; out += c; n += w; }
  }
  return out;
}
const pad = (text: string, w: number): string => text + " ".repeat(Math.max(0, w - width(text)));
const center = (text: string, w: number): string => { const left = Math.max(0, Math.floor((w - width(text)) / 2)); return pad(" ".repeat(left) + text, w); };
const wrap = (text: string, w: number, most: number): string[] => {
  const lines: string[] = [];
  let line = "";
  for (const word of clean(text).split(/ +/)) {
    if (line && width(line) + 1 + width(word) > w) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  lines.push(line);
  return lines.length > most ? [...lines.slice(0, most - 1), cut(`${lines[most - 1]} …`, w)].map((l) => cut(l, w)) : lines.map((l) => cut(l, w));
};

export const time = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
};
const took = (ms: number): string => (ms < 1000 ? `${ms}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : time(ms));
export const count = (n: number): string => (n < 1000 ? String(n) : n < 1e6 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1e6).toFixed(2)}M`);
const clock = (at: number): string => new Date(at).toTimeString().slice(0, 8);

const STEPS: [Step, string][] = [["ticket", "Ticket"], ["build", "Build"], ["check", "Check"], ["review", "Review"], ["hand over", "Hand over"]];
type Paint = (code: number, text: string) => string;
const [BOLD, DIM, RED, GREEN, YELLOW, CYAN, INVERSE] = [1, 2, 31, 32, 33, 36, 7] as const;

/** The state of the last ticket: still going, or how it ended. */
const ending = (v: View): "going" | "merged" | "review" | "owner" | "later" | "stopped" => {
  const { now, past } = v.state!;
  const last = past[0];
  if (last && now && last.number === now.number && last.at >= now.startedAt) return last.how;
  return v.running ? "going" : "stopped";
};

function pipeline(v: View, now: Now, w: number, paint: Paint): string[] {
  const at = STEPS.findIndex(([s]) => s === now.step);
  const how = ending(v);
  const parts = STEPS.map(([, name], i) => {
    if (how === "review" || how === "merged" || i < at) return paint(GREEN, `[✓ ${name}]`);
    if (i > at) return paint(DIM, `[○ ${name}]`);
    if (how === "going") return paint(CYAN, `[● ${name}]`);
    return how === "owner" ? paint(YELLOW, `[▲ ${name}]`) : paint(DIM, `[■ ${name}]`);
  });
  const stop = v.state!.past[0];
  const until = how === "going" ? v.now : how === "stopped" ? (v.state!.endedAt ?? v.now) : stop!.at;
  const facts = [
    how === "going" ? `Step ${at + 1} of ${STEPS.length}` : { merged: "Merged", review: "Finished", owner: "Needs you", later: "Put back for later", stopped: "Stopped" }[how],
    `Time ${time(until - now.startedAt)}`,
    now.round > 1 ? `Fixing, round ${now.round - 1} of ${now.rounds - 1}` : "First try",
  ];
  const line = parts.join(paint(DIM, w > 76 ? " ──▶ " : "─"));
  return [center(line, w), "", center(facts.join("      "), w)];
}

interface Card { title: string; mark: string; status: string; tint: number; lines: string[] }
function cards(v: View): Card[] {
  const { now, needs } = v.state!;
  const how = now ? ending(v) : "stopped";
  const going = how === "going";
  const tools = v.events.filter((e) => e.kind === "tool");
  const checks = v.events.filter((e) => e.kind === "check");
  const results = new Map(v.events.flatMap((e) => (e.kind === "result" ? [[e.id, e.ok] as const] : [])));
  const good = checks.filter((c) => results.get(c.id) === true).length;
  const bad = checks.filter((c) => results.get(c.id) === false).length;
  const busy = checks.findLast((c) => !results.has(c.id));
  const last = tools.at(-1);

  const builder: Card = !now || !now.agent ? { title: "Builder", mark: "○", status: "WAITING", tint: DIM, lines: [going ? "Getting ready" : "No ticket"] }
    : going && now.step === "build" ? { title: "Builder", mark: "●", status: "WORKING", tint: CYAN, lines: [last ? `${last.name} ${last.detail}` : "Reading the ticket"] }
    : { title: "Builder", mark: how === "stopped" ? "■" : "✓", status: how === "stopped" ? "STOPPED" : "DONE", tint: how === "stopped" ? DIM : GREEN, lines: [`${tools.length} tool calls`] };
  if (now?.agent) builder.lines.push(now.agent, `Tokens ${count(now.tokens)} (limit $${now.allowed.toFixed(2)})`);

  const check: Card = { title: "Checks & review", mark: "○", status: "WAITING", tint: DIM, lines: [going ? "For the builder" : "Nothing to check"] };
  if (going && now?.step === "check") Object.assign(check, { mark: "●", status: "WORKING", tint: CYAN, lines: [busy?.name ?? "Setting up"] });
  else if (going && now?.step === "review") Object.assign(check, { mark: "●", status: "WORKING", tint: CYAN, lines: ["A fresh agent reads it"] });
  else if (checks.length && now?.step !== "build") Object.assign(check, bad ? { mark: "✗", status: "FAILED", tint: RED, lines: ["See the messages"] } : { mark: "✓", status: "DONE", tint: GREEN, lines: ["All passed"] });
  if (checks.length) check.lines.push(`${good} passed${bad ? `, ${bad} failed` : ""}`);
  if (now?.step !== "review" || !going) check.lines.push("Run by loom, not by an AI");

  const first = needs[0];
  const others = v.state!.waiting.filter((t) => t.number !== now?.number).length;
  const you: Card = first
    ? { title: "You", mark: "▲", status: "NEEDS YOU", tint: YELLOW, lines: [`#${first.number} ${first.title}`, `Answer in ${first.where}`, needs.length > 1 ? `and ${needs.length - 1} more` : ""] }
    : how === "review" ? { title: "You", mark: "▲", status: "HAVE A LOOK", tint: YELLOW, lines: [`#${now!.number} is finished`, v.state!.past[0]!.text.split("\n")[0]!, v.state!.past[0]!.text.split("\n").find((l) => l.startsWith("Waits for you")) ?? "Merge it if you like it"] }
    : how === "merged" ? { title: "You", mark: "✓", status: "NOTHING TO DO", tint: GREEN, lines: [`#${now!.number} is merged`, others ? `${others} more ticket(s) ready` : "", ""] }
    : { title: "You", mark: "✓", status: "NOTHING TO DO", tint: DIM, lines: [others ? `${others} more ticket(s) ready` : "No other ticket is ready", "", ""] };
  return [builder, check, you];
}

function drawCards(all: Card[], w: number, paint: Paint): string[] {
  if (w < 74) return all.map((c) => { const start = `${c.mark} ${c.title}: ${c.status}`; return pad(paint(c.tint, start) + cut(`  ${clean(c.lines[0] ?? "")}`, w - width(start)), w); });
  const gap = 2;
  const each = Math.floor((w - gap * 2) / 3);
  const inside = each - 4;
  const boxes = all.map((c) => [
    `┌${"─".repeat(each - 2)}┐`,
    `│ ${paint(BOLD, center(c.title.toUpperCase(), inside))} │`,
    `│ ${paint(c.tint, center(`${c.mark} ${c.status}`, inside))} │`,
    ...[0, 1, 2].map((i) => `│ ${center(cut(clean(c.lines[i] ?? ""), inside), inside)} │`),
    `└${"─".repeat(each - 2)}┘`,
  ]);
  return boxes[0]!.map((_, row) => pad(boxes.map((b) => b[row]!).join(" ".repeat(gap)), w));
}

function inspector(v: View, w: number, paint: Paint): string[] {
  if (v.tab === 2) {
    if (!v.diff) return ["The changes show up here when the builder hands in its work."];
    return v.diff.trimEnd().split("\n").map((l) => {
      const text = cut(clean(l), w);
      return /^(\+\+\+|---|diff |index )/.test(l) ? paint(BOLD, text) : l.startsWith("+") ? paint(GREEN, text) : l.startsWith("-") ? paint(RED, text) : l.startsWith("@@") ? paint(CYAN, text) : text;
    });
  }
  if (v.tab === 3) return v.log ? v.log.trimEnd().split("\n").map((l) => cut(clean(l), w)) : ["Nothing logged yet."];

  const results = new Map(v.events.flatMap((e) => (e.kind === "result" ? [[e.id, e] as const] : [])));
  const lines: string[] = [];
  const row = (at: number, tag: string, tint: number, text: string[]) => text.forEach((t, i) => lines.push(i ? `${" ".repeat(21)}${t}` : `${paint(DIM, `> ${clock(at)}`)} ${paint(tint, pad(`[${tag}]`, 9))} ${t}`));
  const room = w - 21;
  for (const e of v.events) {
    if (e.kind === "tool" || e.kind === "check") {
      const r = results.get(e.id);
      const end = r ? ` ──▶ ${r.ok ? "ok" : "failed"} (${took(r.at - e.at)})` : v.running ? " ..." : "";
      const what = e.kind === "tool" ? `${pad(e.name, 6)} ${e.detail}` : e.name;
      if (e.kind === "tool" || v.tab === 0) row(e.at, e.kind === "tool" ? "TOOL" : "CHECK", CYAN, [cut(clean(what), room - width(end)) + paint(r ? (r.ok ? GREEN : RED) : DIM, end)]);
    } else if (v.tab === 0) {
      if (e.kind === "prompt") row(e.at, "PROMPT", YELLOW, [cut(`${clean(e.text.split("\n")[0]!)}`, room - 14) + paint(DIM, ` (${e.text.split("\n").length} lines)`)]);
      if (e.kind === "says") row(e.at, "AGENT", GREEN, wrap(e.text, room, 4));
      if (e.kind === "loom") row(e.at, "LOOM", BOLD, wrap(e.text.split("\n")[0]!, room, 2));
    }
  }
  return lines.length ? lines : [v.tab === 1 ? "No tool calls yet." : "Nothing yet."];
}

export function draw(v: View): string[] {
  const paint: Paint = (code, text) => (v.color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const W = Math.max(40, Math.min(v.cols, 120));
  const w = W - 4;
  const out: string[] = [];
  const line = (text = "") => out.push(`│ ${pad(cut(text, w), w)} │`);
  const rule = (a: string, b: string) => out.push(a + "─".repeat(W - 2) + b);
  const { state } = v;
  const now = state?.now;

  rule("┌", "┐");
  const status = v.running ? "● running" : "■ not running";
  const spent = `Today ~$${v.usdToday.toFixed(2)}`;
  const title = now ? `#${now.number} ${clean(now.title)}` : "No ticket yet";
  const room = w - width(`LOOM │  │ ${spent} │ ${status}`);
  line(`${paint(BOLD, "LOOM")} │ ${pad(cut(title, room), room)} │ ${spent} │ ${paint(v.running ? GREEN : DIM, status)}`);
  rule("├", "┤");
  if (!state || !now) {
    line();
    line(state && v.running ? "Looking for tickets marked ready." : "Nothing has run yet. In your project's folder, start with: loom run");
    line();
  } else {
    for (const l of pipeline(v, now, w, paint)) line(l);
    rule("├", "┤");
    for (const l of drawCards(cards(v), w, paint)) line(l);
  }
  rule("├", "┤");
  const tools = v.events.filter((e) => e.kind === "tool").length;
  const names = [TABS[0], `${TABS[1]} (${tools})`, now?.added || now?.removed ? `${TABS[2]} (+${now.added} -${now.removed})` : TABS[2], TABS[3]];
  const full = names.map((n, i) => ` ${i + 1} ${n} `);
  const short = names.map((_, i) => ` ${i + 1} ${["Messages", "Tools", "Diff", "Log"][i]} `);
  const tabs = width(full.join("  ")) <= w ? full : short;
  line(tabs.map((t, i) => (i === v.tab ? paint(INVERSE, v.color ? t : `[${t.trim()}]`) : t)).join("  "));
  rule("├", "┤");

  const free = Math.max(3, v.rows - out.length - 2);
  const all = inspector(v, w, paint);
  const back = Math.min(v.scroll, Math.max(0, all.length - free));
  const shown = all.slice(Math.max(0, all.length - free - back), all.length - back);
  for (let i = 0; i < free; i++) line(shown[i] ?? "");
  rule("└", "┘");
  out.push(cut(v.asking ?? ` 1-4 or Tab: view   ↑ ↓: scroll${back ? ` (${back} below)` : ""}   ${v.running ? "s: stop loom   " : ""}q: close this screen${v.running ? " (loom keeps running)" : ""}`, W));
  return out;
}

/** The same in a few plain lines, for `loom status` and for other programs. */
export function brief(v: View): string {
  const { state } = v;
  if (!state) return "Loom has not run yet.";
  const lines = [v.running ? `Loom is running, for ${time(v.now - state.startedAt)}.` : "Loom is not running."];
  if (v.running && state.now && ending(v) === "going") {
    const last = v.events.findLast((e) => e.kind === "tool" || e.kind === "check");
    lines.push(`  #${state.now.number} ${clean(state.now.title)}: ${state.now.step}, ${time(v.now - state.now.stepAt)}, ${count(state.now.tokens)} tokens`);
    if (last) lines.push(`     now: ${cut(clean(last.kind === "tool" ? `${last.name} ${last.detail}` : last.name), 100)}`);
  }
  if (state.now && ending(v) === "stopped") lines.push(`  #${state.now.number} ${clean(state.now.title)}: stopped before it was finished, so it starts over next time`);
  for (const p of state.past.slice(0, 5)) lines.push(`  #${p.number} ${clean(p.title)}: ${{ merged: "merged by loom", review: "ready for you to look at", owner: "needs you", later: "put back for later" }[p.how]}\n     ${clean(p.text.split("\n")[0]!)}`);
  const told = new Set(state.past.map((p) => p.number));
  for (const n of state.needs.filter((x) => !told.has(x.number))) lines.push(`  #${n.number} ${clean(n.title)}: needs you, see ${n.where}`);
  const others = state.waiting.filter((t) => t.number !== state.now?.number || state.past[0]?.number === t.number);
  if (state.release) lines.push(`  Everything is merged. Ready for main: ${clean(state.release.url)}`);
  if (others.length) lines.push(`  Ready to build: ${others.map((t) => `#${t.number}`).join(", ")}`);
  lines.push(`Today: about $${v.usdToday.toFixed(2)}, ${count(v.tokensToday)} tokens.`);
  return lines.join("\n");
}
