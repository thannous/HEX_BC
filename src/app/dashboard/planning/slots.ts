// Preview hypothesis, to review with the managers: everyone works 8 h–12 h then 13 h–16 h.
export const workday = { start: 8, pause: 12, resume: 13, end: 16 };
const morning = workday.pause - workday.start;
const pause = workday.resume - workday.pause;
export const capacity = morning + workday.end - workday.resume;

// A position counts the net working hours since the start of the day, so a slot stays one interval across the pause.
export type Span = { from: number; to: number };
type Timed<S> = { site: S; hours: number; from?: number };

const quarters = (n: number) => Number.isInteger(n * 4);
const startable = (clock: number) =>
  quarters(clock) &&
  ((clock >= workday.start && clock < workday.pause) || (clock >= workday.resume && clock < workday.end));
export const starts = Array.from({ length: (workday.end - workday.start) * 4 }, (_, i) => workday.start + i / 4).filter(
  startable,
);
const position = (clock: number) => clock - workday.start - (clock >= workday.resume ? pause : 0);

export function clock(time: number) {
  const minutes = Math.round((time % 1) * 60);
  return Math.floor(time) + " h" + (minutes ? " " + minutes : "");
}
export const between = ({ from, to }: Span) =>
  "de " +
  clock(workday.start + from + (from >= morning ? pause : 0)) +
  " à " +
  clock(workday.start + to + (to > morning ? pause : 0));

/** A part without its own start follows the previous one, from the start of the day. */
export function layout<S>(parts: Timed<S>[]) {
  let cursor = 0;
  return parts.map((part) => {
    const from = part.from === undefined ? cursor : position(part.from);
    cursor = from + part.hours;
    return { site: part.site, from, to: cursor };
  });
}

/** What a planned day holds: slots out of the working day, overlaps, and the hours left without a slot. */
export function inspect<S>(parts: Timed<S>[], absence: number) {
  const slots = layout(parts);
  // The preview only knows how long an absence lasts: it sits at the end of the day.
  const away = absence > 0 ? { from: capacity - absence, to: capacity } : null;
  const outside = parts.some(
    (part, i) => (part.from !== undefined && !startable(part.from)) || slots[i].from < 0 || slots[i].to > capacity,
  );
  const overlaps: (Span & { a: S; b: S | null })[] = [];
  slots.forEach((slot, i) => {
    for (const other of [...slots.slice(i + 1), ...(away ? [{ ...away, site: null }] : [])]) {
      const from = Math.max(slot.from, other.from);
      const to = Math.min(slot.to, other.to);
      if (from < to) overlaps.push({ from, to, a: slot.site, b: other.site });
    }
  });
  const free: Span[] = [];
  let cursor = 0;
  for (const busy of [...slots, ...(away ? [away] : [])].sort((a, b) => a.from - b.from)) {
    if (busy.from > cursor && cursor < capacity) free.push({ from: cursor, to: Math.min(busy.from, capacity) });
    cursor = Math.max(cursor, busy.to);
  }
  if (cursor < capacity) free.push({ from: cursor, to: capacity });
  return { outside, overlaps, free };
}
