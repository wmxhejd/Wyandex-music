import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveDuration, isEventForTrack } from "../src/utils/playbackTime.ts";

test("длительность берётся из метаданных, когда они готовы", () => {
  assert.equal(resolveDuration(213.5, 0), 213.5);
});

test("пока метаданные не загружены, используется длительность трека", () => {
  assert.equal(resolveDuration(NaN, 213_000), 213);
  assert.equal(resolveDuration(0, 213_000), 213);
  assert.equal(resolveDuration(Infinity, 213_000), 213);
});

test("отсутствие обоих источников даёт 0, а не NaN", () => {
  assert.equal(resolveDuration(NaN, 0), 0);
  assert.equal(resolveDuration(NaN, NaN), 0);
  assert.equal(resolveDuration(Infinity, -5), 0);
});

test("событие от прошлого трека отбрасывается", () => {
  assert.equal(isEventForTrack("111", "222"), false);
  assert.equal(isEventForTrack("111", 222), false);
});

test("событие текущего трека принимается", () => {
  assert.equal(isEventForTrack("111", "111"), true);
  assert.equal(isEventForTrack("111", 111), true);
});

test("события без идентификатора трека отбрасываются", () => {
  assert.equal(isEventForTrack(undefined, "111"), false);
  assert.equal(isEventForTrack(undefined, null), false);
  assert.equal(isEventForTrack("111", null), false);
  assert.equal(isEventForTrack("111", undefined), false);
  assert.equal(isEventForTrack("", "111"), false);
});

test("события при переключении трека фильтруются", () => {
  assert.equal(isEventForTrack(undefined, "222"), false);
  assert.equal(isEventForTrack("111", "222"), false);
  assert.equal(isEventForTrack("222", "222"), true);
});
