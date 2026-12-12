export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";

  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  const paddedSecs = secs.toString().padStart(2, "0");

  if (mins < 60) return `${mins}:${paddedSecs}`;

  const hours = Math.floor(mins / 60);
  const restMins = (mins % 60).toString().padStart(2, "0");
  return `${hours}:${restMins}:${paddedSecs}`;
}
