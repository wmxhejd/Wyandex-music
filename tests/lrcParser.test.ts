import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLrc } from "../src/utils/lrcParser.ts";

test("одна строка с таймстемпом", () => {
  assert.deepEqual(parseLrc("[00:12.34]Hello"), [{ time: 12.34, text: "Hello" }]);
});

test("несколько таймстемпов в одной строке дают несколько событий", () => {
  assert.deepEqual(parseLrc("[00:10.00][00:20.00]Chorus"), [
    { time: 10, text: "Chorus" },
    { time: 20, text: "Chorus" },
  ]);
});

test("строки без текста и метатеги отбрасываются", () => {
  assert.deepEqual(parseLrc("[ar:Artist]\n[ti:Title]\n[00:01.00]Line"), [{ time: 1, text: "Line" }]);
});

test("метка времени без миллисекунд", () => {
  assert.deepEqual(parseLrc("[01:05]NoMillis"), [{ time: 65, text: "NoMillis" }]);
});

test("одна цифра после точки — десятые доли секунды", () => {
  assert.deepEqual(parseLrc("[00:12.5]Centi"), [{ time: 12.5, text: "Centi" }]);
});

test("три цифры после точки — миллисекунды", () => {
  assert.deepEqual(parseLrc("[00:12.345]Millis"), [{ time: 12.345, text: "Millis" }]);
});

test("положительный offset сдвигает текст назад", () => {
  assert.deepEqual(parseLrc("[offset:500]\n[00:10.00]Late"), [{ time: 9.5, text: "Late" }]);
});

test("отрицательный offset сдвигает текст вперёд", () => {
  assert.deepEqual(parseLrc("[offset:-2000]\n[00:03.00]Early"), [{ time: 5, text: "Early" }]);
});

test("offset не уводит время ниже нуля", () => {
  assert.deepEqual(parseLrc("[offset:5000]\n[00:01.00]Clamped"), [{ time: 0, text: "Clamped" }]);
});

test("квадратные скобки внутри текста сохраняются", () => {
  assert.deepEqual(parseLrc("[00:05.00]Text [with] brackets"), [{ time: 5, text: "Text [with] brackets" }]);
});

test("вложенные таймстемпы и теги форматирования удаляются из текста", () => {
  assert.deepEqual(parseLrc("[00:01.00]<00:01.50>Word"), [{ time: 1, text: "Word" }]);
});

test("строки сортируются по времени", () => {
  assert.deepEqual(parseLrc("[00:20.00]B\n[00:10.00]A"), [
    { time: 10, text: "A" },
    { time: 20, text: "B" },
  ]);
});

test("пустой и мусорный ввод не падает", () => {
  assert.deepEqual(parseLrc(""), []);
  assert.deepEqual(parseLrc("   \n\n"), []);
  assert.deepEqual(parseLrc("без таймстемпов"), []);
});
