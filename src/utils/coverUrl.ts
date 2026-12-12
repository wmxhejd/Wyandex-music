export function getCoverUrl(coverUri: string | undefined, size: number): string | undefined {
  if (!coverUri) return undefined;

  const formatted = coverUri.replace("%%", `${size}x${size}`);
  if (/^https?:\/\//.test(formatted)) return formatted;
  if (formatted.startsWith("//")) return `https:${formatted}`;
  return `https://${formatted}`;
}
