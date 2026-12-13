import { Track } from "../types";

export interface SavedPlayContext {
  context: "radio" | "playlist" | "album" | "artist" | "search" | "other";
  contextItem?: string | null;
  playlistKind?: number;
  from: string;
}

export interface SavedPlaybackState {
  track: Track;
  queue: Track[];
  queueIndex: number;
  isWaveMode: boolean;
  waveSeeds?: string[];
  sourceTitle: string | null;
  currentTime: number;
  repeat: boolean;
  shuffle: boolean;
  playContext: SavedPlayContext;
}

const STORAGE_KEY = "wyandexmusic_last_playback";
const MAX_SAVED_QUEUE = 50;

export function readSavedPlayback(): SavedPlaybackState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.track || !parsed.track.id || !Array.isArray(parsed.queue)) {
      return null;
    }
    const safeQueue: Track[] = parsed.queue.length > 0 ? parsed.queue : [parsed.track];
    const safeIndex =
      typeof parsed.queueIndex === "number" &&
      parsed.queueIndex >= 0 &&
      parsed.queueIndex < safeQueue.length
        ? parsed.queueIndex
        : Math.max(0, safeQueue.findIndex((t) => String(t.id) === String(parsed.track.id)));
    const safeTime =
      typeof parsed.currentTime === "number" && Number.isFinite(parsed.currentTime) && parsed.currentTime > 0
        ? parsed.currentTime
        : 0;

    return {
      track: parsed.track,
      queue: safeQueue,
      queueIndex: safeIndex,
      isWaveMode: Boolean(parsed.isWaveMode),
      waveSeeds: Array.isArray(parsed.waveSeeds) ? parsed.waveSeeds : undefined,
      sourceTitle: typeof parsed.sourceTitle === "string" ? parsed.sourceTitle : null,
      currentTime: safeTime,
      repeat: Boolean(parsed.repeat),
      shuffle: Boolean(parsed.shuffle),
      playContext: parsed.playContext || {
        context: parsed.isWaveMode ? "radio" : "other",
        contextItem: parsed.isWaveMode ? "user:onyourwave" : null,
        from: "desktop-main_screen-default",
      },
    };
  } catch {
    return null;
  }
}

export function writeSavedPlayback(state: SavedPlaybackState): void {
  try {
    let slicedQueue = state.queue.length > 0 ? state.queue : [state.track];
    let adjustedIndex = state.queueIndex;
    if (slicedQueue.length > MAX_SAVED_QUEUE) {
      const start = Math.max(
        0,
        Math.min(state.queueIndex - 10, slicedQueue.length - MAX_SAVED_QUEUE)
      );
      slicedQueue = slicedQueue.slice(start, start + MAX_SAVED_QUEUE);
      adjustedIndex = Math.max(0, Math.min(slicedQueue.length - 1, state.queueIndex - start));
    }
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        track: state.track,
        queue: slicedQueue,
        queueIndex: adjustedIndex,
        isWaveMode: state.isWaveMode,
        waveSeeds: state.waveSeeds,
        sourceTitle: state.sourceTitle,
        currentTime: Number.isFinite(state.currentTime) ? Math.max(0, state.currentTime) : 0,
        repeat: state.repeat,
        shuffle: state.shuffle,
        playContext: state.playContext,
      })
    );
  } catch {}
}

export function clearSavedPlayback(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
}
