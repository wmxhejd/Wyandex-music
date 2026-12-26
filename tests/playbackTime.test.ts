import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveDuration, isEventForTrack, createPlaybackClock } from "../src/utils/playbackTime.ts";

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

test("часы воспроизведения получают сохранённую позицию", () => {
  const clock = createPlaybackClock(42.125);
  assert.equal(clock.getSnapshot(), 42.125);
});

test("часы воспроизведения принимают дробное время без округления", () => {
  const clock = createPlaybackClock(0);
  clock.setTime(17.123456);
  assert.equal(clock.getSnapshot(), 17.123456);
});

test("одинаковая позиция не уведомляет подписчиков повторно", () => {
  const clock = createPlaybackClock(0);
  let calls = 0;
  clock.subscribe(() => { calls++; });
  clock.setTime(1);
  clock.setTime(1);
  clock.setTime(1);
  assert.equal(calls, 1);
});

test("подписчик получает уже обновлённую позицию", () => {
  const clock = createPlaybackClock(0);
  const values: number[] = [];
  clock.subscribe(() => values.push(clock.getSnapshot()));
  clock.setTime(1.25);
  clock.setTime(4.75);
  assert.deepEqual(values, [1.25, 4.75]);
});

test("отписка прекращает уведомления", () => {
  const clock = createPlaybackClock(0);
  let calls = 0;
  const unsubscribe = clock.subscribe(() => { calls++; });
  clock.setTime(1);
  unsubscribe();
  unsubscribe();
  clock.setTime(2);
  assert.equal(calls, 1);
});

test("часы поддерживают независимых подписчиков", () => {
  const clock = createPlaybackClock(0);
  let first = 0;
  let second = 0;
  const unsubscribe = clock.subscribe(() => { first++; });
  clock.subscribe(() => { second++; });
  clock.setTime(1);
  unsubscribe();
  clock.setTime(2);
  assert.equal(first, 1);
  assert.equal(second, 2);
});

test("перемотка назад и сброс позиции разрешены", () => {
  const clock = createPlaybackClock(120);
  clock.setTime(25);
  assert.equal(clock.getSnapshot(), 25);
  clock.setTime(0);
  assert.equal(clock.getSnapshot(), 0);
});

test("некорректная позиция игнорируется", () => {
  const clock = createPlaybackClock(12);
  let calls = 0;
  clock.subscribe(() => { calls++; });
  clock.setTime(NaN);
  clock.setTime(Infinity);
  clock.setTime(-1);
  assert.equal(clock.getSnapshot(), 12);
  assert.equal(calls, 0);
});

test("некорректная начальная позиция заменяется нулём", () => {
  assert.equal(createPlaybackClock(NaN).getSnapshot(), 0);
  assert.equal(createPlaybackClock(-5).getSnapshot(), 0);
  assert.equal(createPlaybackClock(Infinity).getSnapshot(), 0);
});

test("экземпляры часов воспроизведения независимы", () => {
  const first = createPlaybackClock(1);
  const second = createPlaybackClock(2);
  first.setTime(30);
  assert.equal(first.getSnapshot(), 30);
  assert.equal(second.getSnapshot(), 2);
});
