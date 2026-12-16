// The last words often carry the floor, axis or revision that distinguishes two long labels.
export function labelExcerpt(value: string, limit: number) {
  const chars = Array.from(value);
  const tail = Math.floor(limit / 3);
  return chars.length <= limit ? value : chars.slice(0, limit - tail - 1).join("") + "…" + chars.slice(-tail).join("");
}
