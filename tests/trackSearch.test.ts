import { test } from "node:test";
import assert from "node:assert/strict";
import { filterTracks, highlightParts } from "../src/utils/trackSearch.ts";

const track = (id: string, title: string, artists: string[]) => ({
  id,
  title,
  artists: artists.map((name, i) => ({ id: i, name })),
  durationMs: 1000,
});

const library = [
  track("1", "Ёлка в лесу", ["Земфира"]),
  track("2", "Kino", ["Виктор Цой"]),
  track("3", "Песня без слов", ["Кино"]),
  track("4", "Hello World", ["Artist feat. Other"]),
];

test("пустой запрос возвращает всё", () => {
  assert.equal(filterTracks(library, "").length, 4);
  assert.equal(filterTracks(library, "   ").length, 4);
});

test("поиск по названию трека", () => {
  assert.deepEqual(filterTracks(library, "песня").map((t) => t.id), ["3"]);
  assert.deepEqual(filterTracks(library, "hello").map((t) => t.id), ["4"]);
});

test("латиница находит кириллицу и наоборот", () => {
  // "Kino" — название, "Кино" — исполнитель другого трека
  const ids = filterTracks(library, "kino").map((t) => t.id);
  assert.deepEqual(ids.sort(), ["2", "3"], `латиница должна найти оба: ${ids}`);
});

test("поиск по исполнителю", () => {
  assert.deepEqual(filterTracks(library, "цой").map((t) => t.id), ["2"]);
  assert.deepEqual(filterTracks(library, "zemfira").map((t) => t.id), ["1"]);
});

test("ё и е считаются одной буквой", () => {
  assert.deepEqual(filterTracks(library, "елка").map((t) => t.id), ["1"]);
  assert.deepEqual(filterTracks(library, "ёлка").map((t) => t.id), ["1"]);
});

test("несколько слов ищутся по отдельности в любом порядке", () => {
  assert.deepEqual(filterTracks(library, "hello artist").map((t) => t.id), ["4"]);
  assert.deepEqual(filterTracks(library, "artist hello").map((t) => t.id), ["4"]);
});

test("без совпадений возвращается пустой список", () => {
  assert.deepEqual(filterTracks(library, "нет такого"), []);
});

test("трек без артистов не ломает поиск", () => {
  const odd = [{ id: "9", title: "Без артиста", artists: [], durationMs: 0 }];
  assert.deepEqual(filterTracks(odd, "без").map((t) => t.id), ["9"]);
  assert.deepEqual(filterTracks(odd, "артиста").map((t) => t.id), ["9"]);
});

test("подсветка при пустом запросе не создаёт совпадений", () => {
  assert.deepEqual(highlightParts("Hello", ""), [{ text: "Hello", match: false }]);
});

test("подсветка помечает найденный фрагмент", () => {
  const parts = highlightParts("Hello World", "world");
  assert.deepEqual(parts, [
    { text: "Hello ", match: false },
    { text: "World", match: true },
  ]);
});

test("подсветка не зависит от регистра и ё", () => {
  const parts = highlightParts("Ёлка", "елк");
  assert.equal(parts.map((p) => p.text).join(""), "Ёлка");
  assert.ok(parts.some((p) => p.match));
});

test("подсветка находит все вхождения", () => {
  const parts = highlightParts("la la la", "la");
  assert.equal(parts.filter((p) => p.match).length, 3);
});

test("подсветка сохраняет исходный текст без потерь", () => {
  for (const query of ["o", "World", "hello world", "xyz"]) {
    const parts = highlightParts("Hello World", query);
    assert.equal(parts.map((p) => p.text).join(""), "Hello World");
  }
});
