import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("--help prints something and works", () => {
  const r = spawnSync(process.execPath, ["src/main.ts", "--help"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /\S/);
});
