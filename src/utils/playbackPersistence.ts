import type { Track } from "../types";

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
const MAX_SAVED_QUEUE = 500;
const POSITION_KEY = "wyandexmusic_playback_position";

let lastSnapshot: SavedPlaybackState | null = null;
let lastSnapshotId: string | null = null;
let lastPosition: number | null = null;

function normalizePosition(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function createSnapshotId(): string {
  const values = new Uint32Array(4);
  globalThis.crypto.getRandomValues(values);
  return Array.from(values, (value) => value.toString(16).padStart(8, "0")).join("");
}

function isSameSnapshot(a: SavedPlaybackState, b: SavedPlaybackState): boolean {
  return (
    a.track === b.track &&
    a.queue === b.queue &&
    a.queueIndex === b.queueIndex &&
    a.isWaveMode === b.isWaveMode &&
    a.waveSeeds === b.waveSeeds &&
    a.sourceTitle === b.sourceTitle &&
    a.repeat === b.repeat &&
    a.shuffle === b.shuffle &&
    a.playContext === b.playContext
  );
}

function readPosition(snapshotId: unknown, fallback: number): number {
  if (typeof snapshotId !== "string" || !snapshotId) return fallback;

  try {
    const raw = localStorage.getItem(POSITION_KEY);
    if (!raw) return fallback;
    const position = JSON.parse(raw);

    if (
      position?.snapshotId === snapshotId &&
      typeof position.currentTime === "number" &&
      Number.isFinite(position.currentTime) &&
      position.currentTime >= 0
    ) {
      return position.currentTime;
    }
  } catch {}

  return fallback;
}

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
      currentTime: readPosition(parsed.snapshotId, safeTime),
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
    const currentTime = normalizePosition(state.currentTime);

    if (lastSnapshot && lastSnapshotId && isSameSnapshot(lastSnapshot, state)) {
      if (lastPosition === currentTime) return;

      localStorage.setItem(
        POSITION_KEY,
        JSON.stringify({
          snapshotId: lastSnapshotId,
          currentTime,
        })
      );
      lastPosition = currentTime;
      return;
    }

    const snapshotId = createSnapshotId();
    let slicedQueue = state.queue.length > 0 ? state.queue : [state.track];
    let adjustedIndex = state.queueIndex;
    if (slicedQueue.length > MAX_SAVED_QUEUE) {
      const start = Math.max(
        0,
        Math.min(state.queueIndex - 50, slicedQueue.length - MAX_SAVED_QUEUE)
      );
      slicedQueue = slicedQueue.slice(start, start + MAX_SAVED_QUEUE);
      adjustedIndex = Math.max(0, Math.min(slicedQueue.length - 1, state.queueIndex - start));
    }
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        snapshotId,
        track: state.track,
        queue: slicedQueue,
        queueIndex: adjustedIndex,
        isWaveMode: state.isWaveMode,
        waveSeeds: state.waveSeeds,
        sourceTitle: state.sourceTitle,
        currentTime,
        repeat: state.repeat,
        shuffle: state.shuffle,
        playContext: state.playContext,
      })
    );

    lastSnapshot = { ...state };
    lastSnapshotId = snapshotId;
    lastPosition = currentTime;
  } catch {}
}

export function clearSavedPlayback(): void {
  lastSnapshot = null;
  lastSnapshotId = null;
  lastPosition = null;

  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}

  try {
    localStorage.removeItem(POSITION_KEY);
  } catch {}
}
