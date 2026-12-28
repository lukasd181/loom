// Decides whether ticket 1 is done. Agents may not change it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const split = (...args: string[]) => spawnSync(process.execPath, ["src/split.ts", ...args], { encoding: "utf8" });

test("splits a bill evenly", () => assert.deepEqual(split("100", "4").stdout.trim().split("\n"), ["$25.00", "$25.00", "$25.00", "$25.00"]));
test("the shares always add up to the bill", () => assert.deepEqual(split("100", "3").stdout.trim().split("\n"), ["$33.34", "$33.33", "$33.33"]));
for (const [bill, people] of [["100", "0"], ["-5", "2"], ["abc", "2"], ["100", "2.5"]] as const) {
  test(`refuses ${bill} for ${people}`, () => {
    const r = split(bill, people);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /\S/);
  });
}
