import test from "node:test";
import assert from "node:assert/strict";
import {
  clearSavedPlayback,
  readSavedPlayback,
  writeSavedPlayback,
} from "../src/utils/playbackPersistence.ts";
import type { SavedPlaybackState } from "../src/utils/playbackPersistence.ts";

const storage = new Map<string, string>();
const writes: string[] = [];
const snapshotKey = "wyandexmusic_last_playback";
const positionKey = "wyandexmusic_playback_position";

let failWrites = false;

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem(key: string) {
      return storage.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (failWrites) throw new Error("Storage unavailable");
      writes.push(key);
      storage.set(key, value);
    },
    removeItem(key: string) {
      storage.delete(key);
    },
  },
});

function reset() {
  failWrites = false;
  clearSavedPlayback();
  storage.clear();
  writes.length = 0;
}

function createState(): SavedPlaybackState {
  const queue = Array.from({ length: 100 }, (_, index) => ({
    id: String(index + 1),
    title: "Track " + index,
    artists: [{ id: 1, name: "Artist" }],
    durationMs: 180000,
  }));

  return {
    track: queue[60],
    queue,
    queueIndex: 60,
    isWaveMode: true,
    waveSeeds: ["artist:1"],
    sourceTitle: "Wave",
    currentTime: 12,
    repeat: false,
    shuffle: false,
    playContext: {
      context: "radio",
      from: "desktop",
    },
  };
}

test("playback restores a sliced queue and adjusted index", () => {
  reset();
  const queue = Array.from({ length: 700 }, (_, index) => ({
    id: String(index + 1),
    title: "Track " + index,
    artists: [{ id: 1, name: "Artist" }],
    durationMs: 180000,
  }));
  const state: SavedPlaybackState = {
    ...createState(),
    track: queue[300],
    queue,
    queueIndex: 300,
  };
  writeSavedPlayback(state);
  const saved = readSavedPlayback();

  assert.equal(saved?.queue.length, 500);
  assert.equal(saved?.queueIndex, 100);
  assert.equal(saved?.queue[100].id, state.track.id);
  assert.equal(saved?.currentTime, 12);
});

test("playback updates position without rewriting the queue", () => {
  reset();
  const state = createState();
  writeSavedPlayback(state);
  const original = storage.get(snapshotKey);

  for (let i = 1; i <= 100; i++) {
    writeSavedPlayback({ ...state, currentTime: i + 0.25 });
  }

  assert.equal(writes.filter((key) => key === snapshotKey).length, 1);
  assert.equal(writes.filter((key) => key === positionKey).length, 100);
  assert.equal(storage.get(snapshotKey), original);
  assert.equal(readSavedPlayback()?.currentTime, 100.25);
});

test("playback ignores duplicate position writes", () => {
  reset();
  const state = createState();
  writeSavedPlayback(state);
  writeSavedPlayback(state);
  writeSavedPlayback({ ...state, currentTime: 12 });

  assert.equal(writes.length, 1);
});

test("playback saves changed settings and queue", () => {
  reset();
  const state = createState();
  writeSavedPlayback(state);
  const changed = { ...state, repeat: true, shuffle: true };
  writeSavedPlayback(changed);
  writeSavedPlayback({ ...changed, queue: [...state.queue] });

  assert.equal(writes.filter((key) => key === snapshotKey).length, 3);
  assert.equal(readSavedPlayback()?.repeat, true);
  assert.equal(readSavedPlayback()?.shuffle, true);
});

test("playback rejects a position belonging to an older snapshot", () => {
  reset();
  const state = createState();
  writeSavedPlayback(state);
  writeSavedPlayback({ ...state, currentTime: 90 });
  const oldPosition = storage.get(positionKey)!;

  writeSavedPlayback({
    ...state,
    track: state.queue[61],
    queueIndex: 61,
    currentTime: 0,
  });

  storage.set(positionKey, oldPosition);
  assert.equal(readSavedPlayback()?.currentTime, 0);
  assert.equal(readSavedPlayback()?.track.id, state.queue[61].id);
});

test("playback reads legacy snapshots", () => {
  reset();
  const state = createState();
  storage.set(snapshotKey, JSON.stringify(state));

  assert.equal(readSavedPlayback()?.currentTime, 12);
  assert.equal(readSavedPlayback()?.track.id, state.track.id);
});

test("playback ignores corrupted position data", () => {
  reset();
  const state = createState();
  writeSavedPlayback(state);
  storage.set(positionKey, "{invalid");

  assert.equal(readSavedPlayback()?.currentTime, 12);
});

test("playback clears snapshot, position and memory cache", () => {
  reset();
  const state = createState();
  writeSavedPlayback(state);
  writeSavedPlayback({ ...state, currentTime: 45 });
  clearSavedPlayback();

  assert.equal(storage.size, 0);
  assert.equal(readSavedPlayback(), null);

  writeSavedPlayback(state);
  assert.ok(storage.has(snapshotKey));
});

test("playback retries failed position writes", () => {
  reset();
  const state = createState();
  writeSavedPlayback(state);

  failWrites = true;
  writeSavedPlayback({ ...state, currentTime: 55 });
  assert.equal(readSavedPlayback()?.currentTime, 12);

  failWrites = false;
  writeSavedPlayback({ ...state, currentTime: 55 });
  assert.equal(readSavedPlayback()?.currentTime, 55);
});

test("playback normalizes invalid positions", () => {
  reset();
  const state = createState();
  writeSavedPlayback({ ...state, currentTime: Number.NaN });
  assert.equal(readSavedPlayback()?.currentTime, 0);

  writeSavedPlayback({ ...state, currentTime: -5 });
  assert.equal(readSavedPlayback()?.currentTime, 0);
});
