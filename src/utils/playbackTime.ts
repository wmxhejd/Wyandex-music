export function resolveDuration(audioDuration: number, fallbackMs: number): number {
  if (Number.isFinite(audioDuration) && audioDuration > 0) {
    return audioDuration;
  }

  if (Number.isFinite(fallbackMs) && fallbackMs > 0) {
    return fallbackMs / 1000;
  }

  return 0;
}

export function isEventForTrack(
  audioTrackId: string | undefined,
  activeTrackId: string | number | null | undefined,
): boolean {
  if (!audioTrackId || activeTrackId === null || activeTrackId === undefined) return true;
  return audioTrackId === String(activeTrackId);
}
