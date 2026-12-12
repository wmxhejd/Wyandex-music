const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p",
  р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch",
  ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

const LATIN_TO_CYRILLIC_DIGRAPHS: [string, string][] = [
  ["shch", "щ"], ["sch", "щ"], ["zh", "ж"], ["kh", "х"], ["ts", "ц"],
  ["ch", "ч"], ["sh", "ш"], ["yu", "ю"], ["ya", "я"], ["yo", "ё"],
  ["ye", "е"], ["iy", "ий"], ["ay", "ай"], ["oy", "ой"], ["ey", "ей"],
];

const LATIN_TO_CYRILLIC: Record<string, string> = {
  a: "а", b: "б", c: "к", d: "д", e: "е", f: "ф", g: "г", h: "х",
  i: "и", j: "й", k: "к", l: "л", m: "м", n: "н", o: "о", p: "п",
  q: "к", r: "р", s: "с", t: "т", u: "у", v: "в", w: "в", x: "кс",
  y: "ы", z: "з",
};

const YO_TO_E: Record<string, string> = { "ё": "е" };

function foldYo(value: string): string {
  let out = "";
  for (const char of value) {
    out += YO_TO_E[char] ?? char;
  }
  return out;
}

export { foldYo };

/** Приводит строку к сравнимому виду: нижний регистр, ё→е, без пунктуации. */
export function normalizeText(value: string): string {
  return foldYo(value.toLowerCase())
    .normalize("NFD")
    // Cyrillic й decomposes to и + breve; rebuild it before stripping accents
    .replace(/и\u0306/g, "й")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function cyrillicToLatin(value: string): string {
  let out = "";
  for (const char of value) {
    out += CYRILLIC_TO_LATIN[char] ?? char;
  }
  return out;
}

export function latinToCyrillic(value: string): string {
  let out = "";
  let rest = value;

  while (rest.length > 0) {
    const digraph = LATIN_TO_CYRILLIC_DIGRAPHS.find(([from]) => rest.startsWith(from));
    if (digraph) {
      out += digraph[1];
      rest = rest.slice(digraph[0].length);
      continue;
    }

    const char = rest[0];
    if (char === "y") {
      // после гласной или в конце слова — «й», иначе «ы»
      const prev = out[out.length - 1] ?? "";
      const isVowel = "аеёиоуыэюя".includes(prev);
      const isLast = rest.length === 1;
      out += isLast || isVowel ? "й" : "ы";
      rest = rest.slice(1);
      continue;
    }

    out += LATIN_TO_CYRILLIC[char] ?? char;
    rest = rest.slice(1);
  }

  return out;
}

/**
 * Все формы строки, которые имеет смысл сравнивать между собой:
 * исходная, латинская и кириллическая расшифровки.
 */
export function searchVariants(value: string): string[] {
  const base = normalizeText(value);
  if (!base) return [];

  const variants = new Set<string>([base, cyrillicToLatin(base), latinToCyrillic(base)]);

  // упрощённые написания: tsoy → coy, kh → h, yu → u
  const simplified = cyrillicToLatin(base)
    .replace(/ts/g, "c")
    .replace(/kh/g, "h")
    .replace(/yu/g, "u")
    .replace(/ya/g, "a")
    .replace(/zh/g, "j")
    .replace(/sch/g, "shch");

  variants.add(simplified);
  variants.add(simplified.replace(/(.)\1+/g, "$1"));

  return [...variants].filter(Boolean);
}

/** Расстояние Дамерау — Левенштейна (учитывает перестановку соседних букв). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const rows = a.length + 1;
  const cols = b.length + 1;
  const matrix: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );

  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost,
      );

      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        matrix[i][j] = Math.min(matrix[i][j], matrix[i - 2][j - 2] + cost);
      }
    }
  }

  return matrix[rows - 1][cols - 1];
}

/** Допустимое число опечаток зависит от длины слова. */
export function allowedTypos(length: number): number {
  if (length <= 2) return 0;
  if (length <= 4) return 1;
  if (length <= 8) return 2;
  return 3;
}

function tokenMatches(needle: string, hayToken: string): number {
  if (hayToken === needle) return 100;
  if (hayToken.startsWith(needle)) return 85;
  if (hayToken.includes(needle)) return 70;

  const distance = editDistance(needle, hayToken);
  const allowed = allowedTypos(needle.length);
  if (distance <= allowed) return 55 - distance * 10;

  return 0;
}

/**
 * Оценка соответствия строки запросу. 0 — не подходит.
 * Каждое слово запроса должно найтись хотя бы в одной форме.
 */
export function scoreText(text: string, query: string): number {
  const queryTokens = normalizeText(query).split(" ").filter(Boolean);
  if (queryTokens.length === 0) return 1;

  const haystackTokens = new Set<string>();
  for (const variant of searchVariants(text)) {
    for (const token of variant.split(" ")) {
      if (token) haystackTokens.add(token);
    }
  }

  if (haystackTokens.size === 0) return 0;

  let total = 0;
  for (const queryToken of queryTokens) {
    let best = 0;
    for (const queryVariant of searchVariants(queryToken)) {
      for (const hayToken of haystackTokens) {
        best = Math.max(best, tokenMatches(queryVariant, hayToken));
        if (best === 100) break;
      }
      if (best === 100) break;
    }

    if (best === 0) return 0;
    total += best;
  }

  return total / queryTokens.length;
}

/** Оценка по объединённому тексту: слова запроса могут быть в разных полях. */
export function scoreCombined(parts: string[], query: string): number {
  return scoreText(parts.filter(Boolean).join(" "), query);
}
