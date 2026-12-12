import { test } from "node:test";
import assert from "node:assert/strict";
import { getFontStack, filterFonts, paginateFonts, FONT_PAGE_SIZE, DEFAULT_FONT_NAME, DEFAULT_FONT_STACK } from "../src/utils/fonts.ts";

test("пустое значение даёт системный стек", () => {
  const stack = getFontStack("");
  assert.ok(stack.includes("system-ui"));
  assert.equal(getFontStack(null), stack);
  assert.equal(getFontStack(undefined), stack);
});

test("выбранный шрифт идёт первым с фолбэком", () => {
  const stack = getFontStack("Noto Serif");
  assert.ok(stack.startsWith('"Noto Serif"'), stack);
  assert.ok(stack.includes("sans-serif"));
});

test("кавычки и обратные слэши в имени не ломают CSS", () => {
  const stack = getFontStack('Bad"Name\\Here');
  assert.equal(stack.startsWith('"BadNameHere"'), true, stack);
});

test("поиск без запроса возвращает весь список", () => {
  const fonts = ["Arial", "Noto Sans", "Ubuntu"];
  assert.deepEqual(filterFonts(fonts, ""), fonts);
  assert.deepEqual(filterFonts(fonts, "   "), fonts);
});

test("поиск нечувствителен к регистру и ищет подстроку", () => {
  const fonts = ["Arial", "Noto Sans", "Ubuntu", "JetBrainsMono"];
  assert.deepEqual(filterFonts(fonts, "noto"), ["Noto Sans"]);
  assert.deepEqual(filterFonts(fonts, "MONO"), ["JetBrainsMono"]);
  assert.deepEqual(filterFonts(fonts, " u"), ["Ubuntu"]);
});

test("поиск без совпадений даёт пустой список", () => {
  assert.deepEqual(filterFonts(["Arial"], "zzz"), []);
});

test("пагинация ограничивает число отрисованных строк", () => {
  const fonts = Array.from({ length: 100 }, (_, i) => `Font ${i}`);
  assert.equal(paginateFonts(fonts, FONT_PAGE_SIZE).length, FONT_PAGE_SIZE);
  assert.equal(paginateFonts(fonts, 10).length, 10);
});

test("пагинация не выходит за границы списка", () => {
  const fonts = ["A", "B"];
  assert.deepEqual(paginateFonts(fonts, 40), ["A", "B"]);
  assert.deepEqual(paginateFonts(fonts, 0), []);
  assert.deepEqual(paginateFonts([], 40), []);
});

test("по умолчанию используется человеческий шрифт, а не голый sans-serif", () => {
  assert.equal(getFontStack(""), DEFAULT_FONT_STACK);
  assert.ok(DEFAULT_FONT_STACK.includes(DEFAULT_FONT_NAME), DEFAULT_FONT_STACK);
  assert.ok(DEFAULT_FONT_STACK.includes("system-ui"), "должен быть фолбэк");
});

test("выбранный шрифт падает обратно на дефолтный, а не на system-ui", () => {
  assert.ok(getFontStack("Ubuntu").includes(DEFAULT_FONT_NAME));
});
