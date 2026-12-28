import assert from "node:assert/strict";
import { test } from "node:test";
import { dollars } from "../src/money.ts";

test("shows cents as dollars", () => assert.equal(dollars(1250), "$12.50"));
