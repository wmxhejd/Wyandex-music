export const FONT_EVENT = "font-settings-updated";
export const FONT_STORAGE_KEY = "wyandexmusic_font";

export const DEFAULT_FONT_NAME = "Noto Sans";
export const DEFAULT_FONT_STACK =
  '"Noto Sans", "Cantarell", "DejaVu Sans", "Liberation Sans", system-ui, sans-serif';

function quoteFontFamily(name: string): string {
  return `"${name.replace(/["\\]/g, "")}"`;
}

export function getFontStack(name: string | null | undefined): string {
  if (!name) return DEFAULT_FONT_STACK;
  return `${quoteFontFamily(name)}, "Noto Sans", system-ui, sans-serif`;
}

export function applyFont(fontFamily: string | null): void {
  const stack = getFontStack(fontFamily);
  const root = document.documentElement;
  root.style.setProperty("--app-font", stack);
  root.style.setProperty("--app-font-numeric", stack);
}

export function readFont(): string {
  return localStorage.getItem(FONT_STORAGE_KEY) || "";
}

export function saveFont(fontFamily: string): void {
  localStorage.setItem(FONT_STORAGE_KEY, fontFamily);
  applyFont(fontFamily);
  window.dispatchEvent(new Event(FONT_EVENT));
}

export function filterFonts(fonts: string[], query: string): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return fonts;
  return fonts.filter((font) => font.toLowerCase().includes(needle));
}

export const FONT_PAGE_SIZE = 40;

export function paginateFonts(fonts: string[], limit: number): string[] {
  if (limit <= 0) return [];
  return fonts.slice(0, limit);
}
