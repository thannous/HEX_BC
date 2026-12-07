// The rail opens (its full menu, a space's pages) only where it is a rail, the shell's 64rem.
const RAIL_QUERY = "(width >= 64rem)";

export function railShown() {
  return typeof window.matchMedia === "function" && window.matchMedia(RAIL_QUERY).matches;
}

/** A duration the stylesheet gives (`150ms`, `0.25s`), in milliseconds. */
export function cssDuration(element: Element, name: string) {
  const value = getComputedStyle(element).getPropertyValue(name).trim();
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount)) return 0;
  return value.endsWith("ms") ? amount : amount * 1000;
}
