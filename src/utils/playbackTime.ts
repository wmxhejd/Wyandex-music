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
