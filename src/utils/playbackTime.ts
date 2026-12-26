export function resolveDuration(audioDuration: number, fallbackMs: number): number {
  const fallbackSecs = Number.isFinite(fallbackMs) && fallbackMs > 0 ? fallbackMs / 1000 : 0;

  if (Number.isFinite(audioDuration) && audioDuration > 0) {
    if (fallbackSecs > 5 && audioDuration < fallbackSecs * 0.25) {
      return fallbackSecs;
    }
    return audioDuration;
  }

  return fallbackSecs;
}

export function isEventForTrack(
  audioTrackId: string | undefined,
  activeTrackId: string | number | null | undefined,
): boolean {
  if (!audioTrackId || activeTrackId === null || activeTrackId === undefined) return false;
  return audioTrackId === String(activeTrackId);
}

export function createPlaybackClock(initialTime: number) {
  let time = Number.isFinite(initialTime) && initialTime >= 0 ? initialTime : 0;
  const listeners = new Set<() => void>();

  const getSnapshot = () => time;

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const setTime = (next: number) => {
    if (!Number.isFinite(next) || next < 0 || next === time) return;
    time = next;
    for (const listener of listeners) {
      listener();
    }
  };

  return { getSnapshot, subscribe, setTime };
}

export type PlaybackClock = ReturnType<typeof createPlaybackClock>;
