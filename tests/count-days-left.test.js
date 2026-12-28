import test from "node:test";
import assert from "node:assert/strict";
import { countDaysLeft } from "../scripts/count-days-left.js";

test("no days are left once the time has passed", () => {
  assert.equal(countDaysLeft(1_000, 2_000), 0);
});
