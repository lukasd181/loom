import assert from "node:assert/strict";
import { test } from "node:test";
import type { Event, State } from "../src/live.ts";
import { brief, draw, width, type View } from "../src/screen.ts";

const T = new Date(2026, 11, 28, 10, 41, 0).getTime();
const events: Event[] = [
  { at: T, kind: "loom", text: "building with Claude Code" },
  { at: T + 1000, kind: "prompt", text: "You are building one ticket\nline\nline" },
  { at: T + 2000, kind: "says", text: "I'll read the code first." },
  { at: T + 3000, kind: "tool", id: "a", name: "Read", detail: "src/money.ts" },
  { at: T + 3120, kind: "result", id: "a", ok: true },
  { at: T + 4000, kind: "tool", id: "b", name: "Bash", detail: "npm test" },
];
const state: State = {
  project: "p", startedAt: T, waiting: [], needs: [], past: [],
  now: { number: 104, title: "Add a login", agent: "Claude Code", step: "build", startedAt: T, stepAt: T, round: 1, rounds: 4, tokens: 14_200, allowed: 3, added: 0, removed: 0 },
};
const view = (more: Partial<View> = {}, now: Partial<State["now"]> = {}, rest: Partial<State> = {}): View => ({
  state: { ...state, now: { ...state.now!, ...now }, ...rest }, running: true, events, diff: "", log: "", usdToday: 0.42, tokensToday: 20_000, now: T + 108_000, cols: 100, rows: 40, tab: 0, scroll: 0, color: false, ...more,
});
const text = (v: View) => draw(v).join("\n");

test("shows the ticket, the pipeline, each worker and what the agent did", () => {
  const t = text(view());
  assert.match(t, /LOOM │ #104 Add a login +│ Today ~\$0\.42 │ ● running/);
  assert.match(t, /\[✓ Ticket\] ──▶ \[● Build\] ──▶ \[○ Check\] ──▶ \[○ Review\] ──▶ \[○ Hand over\]/);
  assert.match(t, /Step 2 of 5 +Time 1m 48s +First try/);
  assert.match(t, /● WORKING[\s\S]*Bash npm test[\s\S]*Claude Code[\s\S]*Tokens 14\.2k \(limit \$3\.00\)/);
  assert.match(t, /> 10:41:01 \[PROMPT\] +You are building one ticket \(3 lines\)/);
  assert.match(t, /> 10:41:03 \[TOOL\] +Read +src\/money\.ts ──▶ ok \(120ms\)/);
  assert.match(t, /> 10:41:04 \[TOOL\] +Bash +npm test \.\.\./);
});

test("every line has the same width and it fits the window, whatever its size or the text in it", () => {
  const nasty: Event[] = [...events, { at: T, kind: "says", text: "日本語のテキスト 🧪 ".repeat(40) }, { at: T, kind: "tool", id: "c", name: "Bash", detail: `echo ${"x".repeat(400)}` }];
  for (const cols of [40, 60, 80, 100, 200]) for (const rows of [24, 40]) for (const tab of [0, 1, 2, 3]) for (const color of [true, false]) {
    const lines = draw(view({ cols, rows, tab, color, events: nasty, diff: "diff --git a b\n+ü\n-x\n", log: "line\n".repeat(99) }, { title: "タイトル ".repeat(30) }));
    const box = lines.slice(0, -1);
    assert.deepEqual([...new Set(box.map(width))], [Math.min(cols, 120)], `${cols}x${rows}, tab ${tab}`);
    assert.ok(lines.length <= rows, `${lines.length} lines in ${rows} rows, ${cols} columns`);
  }
});

test("text from an agent can't control the terminal", () => {
  const evil: Event[] = [{ at: T, kind: "says", text: "a\x1b[2Jb\x07c\u202ed" }, { at: T, kind: "tool", id: "x", name: "Bash", detail: "\x1b]0;title\x07 ls\r\n" }];
  for (const tab of [0, 1, 2, 3]) assert.doesNotMatch(text(view({ tab, events: evil, diff: "+\x1b[31mred", log: "\x1b[2J" }, { title: "\x1b[2Jt" })), /[\x00-\x09\x0b-\x1f\x7f\u202e]/);
});

test("tabs show the tool calls, the changes and the log", () => {
  assert.doesNotMatch(text(view({ tab: 1 })), /PROMPT/);
  assert.match(text(view({ tab: 2 })), /show up here when the builder hands in/);
  assert.match(text(view({ tab: 2, diff: "+new\n-old" }, { added: 1, removed: 1 })), /Git diff \(\+1 -1\)[\s\S]*\+new[\s\S]*-old/);
  assert.match(text(view({ tab: 3, log: "10:41  #104  hello" })), /#104  hello/);
  const long = Array.from({ length: 200 }, (_, i) => `row ${i}`).join("\n");
  assert.match(text(view({ tab: 3, log: long })), /row 199/);
  assert.match(text(view({ tab: 3, log: long, scroll: 50 })), /row 149[\s\S]*50 below/);
});

test("shows how a ticket ended, and what the owner has to do", () => {
  const done = { number: 104, title: "Add a login", at: T + 50_000 };
  const checks: Event[] = [...events, { at: T, kind: "check", id: "k", name: "npm run check" }, { at: T + 2100, kind: "result", id: "k", ok: true }];
  const good = view({ running: false, events: checks }, { step: "hand over" }, { past: [{ ...done, how: "review", text: "branch ticket/104-ab\nmore" }] });
  assert.match(text(good), /\[✓ Hand over\][\s\S]*Finished +Time 50s[\s\S]*✓ DONE[\s\S]*HAVE A LOOK[\s\S]*branch ticket\/104-ab/);
  assert.match(brief(good), /not running[\s\S]*#104 Add a login: ready for you to look at\n     branch ticket\/104-ab/);
  const asks = view({ running: false }, {}, { past: [{ ...done, how: "owner", text: "Claude Code asks: which one?" }], needs: [{ number: 104, title: "Add a login", where: "tickets/104.md" }] });
  assert.match(text(asks), /\[▲ Build\][\s\S]*NEEDS YOU[\s\S]*Answer in tickets\/104\.md/);
  assert.match(text(view({ running: false }, {}, { endedAt: T + 9000 })), /\[■ Build\][\s\S]*Stopped +Time 9s[\s\S]*STOPPED/);
  const both = { waiting: [{ number: 104, title: "Add a login" }, { number: 105, title: "Next" }] };
  assert.match(brief(view({}, {}, both)), /Ready to build: #105/);
  assert.match(brief(view({ running: false }, {}, { ...both, endedAt: T })), /stopped before it was finished/);
  const failing: Event[] = [...events, { at: T, kind: "check", id: "k", name: "npm run check" }, { at: T + 9, kind: "result", id: "k", ok: false }];
  assert.match(text(view({ events: failing }, { step: "check" })), /1 failed/);
});

test("says so when nothing has run", () => {
  assert.match(text(view({ state: null, running: false, events: [] })), /Nothing has run yet[\s\S]*loom run/);
  assert.match(brief(view({ state: null })), /has not run yet/);
});
