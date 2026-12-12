import { test } from "node:test";
import assert from "node:assert/strict";
import { formatTime } from "../src/utils/formatTime.ts";

test("обычные значения", () => {
  assert.equal(formatTime(0), "0:00");
  assert.equal(formatTime(5), "0:05");
  assert.equal(formatTime(65), "1:05");
  assert.equal(formatTime(599.9), "9:59");
});

test("часы не превращаются в минуты больше 59", () => {
  assert.equal(formatTime(3725), "1:02:05");
  assert.equal(formatTime(3600), "1:00:00");
});

test("невалидные значения не дают мусор в интерфейсе", () => {
  for (const value of [NaN, Infinity, -Infinity, -5]) {
    assert.equal(formatTime(value), "0:00");
  }
});
