// The last words often carry the floor, axis or revision that distinguishes two long labels.
export function labelExcerpt(value: string, limit: number) {
  const chars = Array.from(value);
  if (chars.length <= limit) return value;
  // Prefer whole words for prose. Codes and unbroken file names still need both ends.
  const lastGap = chars.indexOf(" ", chars.length - Math.floor(limit * 0.45));
  const tailLength = chars.length - lastGap - 1;
  if (lastGap >= 0 && tailLength >= limit / 4) {
    const firstGap = chars.lastIndexOf(" ", limit - 3 - tailLength);
    if (firstGap >= limit / 3) return chars.slice(0, firstGap).join("") + " … " + chars.slice(lastGap + 1).join("");
  }
  const tail = Math.floor(limit / 3);
  return chars.slice(0, limit - tail - 1).join("") + "…" + chars.slice(-tail).join("");
}
