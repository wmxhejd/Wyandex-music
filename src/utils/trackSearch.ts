import type { Track } from "../types";
import { foldYo, normalizeText, scoreText, scoreCombined, searchVariants } from "./searchEngine.ts";

export interface MatchRange {
  start: number;
  end: number;
}

function trackScore(track: Track, query: string): number {
  const artists = track.artists?.map((artist) => artist.name).join(" ") ?? "";
  const titleScore = scoreText(track.title, query);
  const artistScore = scoreText(artists, query);
  const combinedScore = scoreCombined([track.title, artists], query);

  // заголовок весит больше, но совпадение по артисту или по обоим полям тоже годится
  return Math.max(titleScore, artistScore * 0.95, combinedScore * 0.98);
}

export function filterTracks(tracks: Track[], query: string): Track[] {
  if (!normalizeText(query)) return tracks;

  return tracks
    .map((track) => ({ track, score: trackScore(track, query) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);
}

/** Диапазоны совпадений в исходной строке — для подсветки. */
export function findMatchRanges(text: string, query: string): MatchRange[] {
  const needles = normalizeText(query).split(" ").filter(Boolean);
  if (needles.length === 0) return [];

  // loweredText[i] === text[i].toLowerCase() with ё→е, so indices stay aligned
  const loweredText = foldYo(text.toLowerCase());
  const ranges: MatchRange[] = [];

  for (const needle of needles) {
    for (const variant of searchVariants(needle)) {
      if (variant.length < 2) continue;

      let from = 0;
      let found = false;
      while (from <= loweredText.length - variant.length) {
        const index = loweredText.indexOf(variant, from);
        if (index === -1) break;
        ranges.push({ start: index, end: index + variant.length });
        from = index + variant.length;
        found = true;
      }

      if (found) break;
    }
  }

  ranges.sort((a, b) => a.start - b.start);

  const merged: MatchRange[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }

  return merged;
}

export function highlightParts(text: string, query: string): { text: string; match: boolean }[] {
  const ranges = findMatchRanges(text, query);
  if (ranges.length === 0) return [{ text, match: false }];

  const parts: { text: string; match: boolean }[] = [];
  let cursor = 0;

  for (const range of ranges) {
    if (range.start > cursor) {
      parts.push({ text: text.slice(cursor, range.start), match: false });
    }
    parts.push({ text: text.slice(range.start, range.end), match: true });
    cursor = range.end;
  }

  if (cursor < text.length) {
    parts.push({ text: text.slice(cursor), match: false });
  }

  return parts;
}
