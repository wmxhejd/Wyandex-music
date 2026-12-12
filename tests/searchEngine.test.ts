import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeText,
  cyrillicToLatin,
  latinToCyrillic,
  searchVariants,
  editDistance,
  allowedTypos,
  scoreText,
} from "../src/utils/searchEngine.ts";

test("нормализация убирает регистр, пунктуацию и ё", () => {
  assert.equal(normalizeText("  Ёлка,   Песня!  "), "елка песня");
  assert.equal(normalizeText("Hello-World"), "hello world");
  assert.equal(normalizeText(""), "");
});

test("транслитерация кириллицы в латиницу", () => {
  assert.equal(cyrillicToLatin("цой"), "tsoy");
  assert.equal(cyrillicToLatin("кино"), "kino");
  assert.equal(cyrillicToLatin("щука"), "schuka");
});

test("обратная транслитерация латиницы в кириллицу", () => {
  assert.equal(latinToCyrillic("kino"), "кино");
  assert.equal(latinToCyrillic("tsoy"), "цой");
  assert.equal(latinToCyrillic("shchuka"), "щука");
});

test("транслитерация не трогает цифры и пробелы", () => {
  assert.equal(cyrillicToLatin("трек 5"), "trek 5");
  assert.equal(latinToCyrillic("kino 5"), "кино 5");
});

test("варианты поиска содержат обе раскладки", () => {
  const variants = searchVariants("Цой");
  assert.ok(variants.includes("цой"), variants.join(","));
  assert.ok(variants.includes("tsoy"), variants.join(","));
});

test("расстояние считает вставку, замену и перестановку", () => {
  assert.equal(editDistance("kino", "kino"), 0);
  assert.equal(editDistance("kino", "kinoo"), 1);
  assert.equal(editDistance("kino", "kono"), 1);
  assert.equal(editDistance("kino", "kion"), 1, "перестановка = 1");
  assert.equal(editDistance("", "abc"), 3);
});

test("допуск опечаток растёт с длиной слова", () => {
  assert.equal(allowedTypos(1), 0);
  assert.equal(allowedTypos(3), 1);
  assert.equal(allowedTypos(6), 2);
  assert.equal(allowedTypos(12), 3);
});

test("опечатка в запросе всё равно находит трек", () => {
  assert.ok(scoreText("Виктор Цой", "цои") > 0);
  assert.ok(scoreText("Кино", "кино") > 0);
  assert.ok(scoreText("Земфира", "земфирп") > 0, "замена последней буквы");
  assert.ok(scoreText("Земфира", "земифра") > 0, "перестановка букв");
});

test("слишком далёкий запрос не даёт ложных совпадений", () => {
  assert.equal(scoreText("Земфира", "металлика"), 0);
  assert.equal(scoreText("Кино", "абвгдеж"), 0);
});

test("префикс и подстрока тоже совпадают", () => {
  assert.ok(scoreText("Земфира", "земф") > 0);
  assert.ok(scoreText("Виктор Цой", "цой") > 0);
});

test("латиница находит кириллицу и обратно", () => {
  assert.ok(scoreText("Виктор Цой", "tsoy") > 0);
  assert.ok(scoreText("Виктор Цой", "coi") > 0, "упрощённая запись");
  assert.ok(scoreText("Kino", "кино") > 0);
});

test("пустой запрос не отсекает ничего", () => {
  assert.ok(scoreText("что угодно", "") > 0);
  assert.ok(scoreText("что угодно", "   ") > 0);
});
