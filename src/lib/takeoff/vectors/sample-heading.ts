import type { VectorText } from "./extraction";
import { textFrame, type Point } from "./geometry";

/** Immediate sample rows in the heading's own writing direction, including turned sheets. */
export function sampleHeading(texts: readonly VectorText[]) {
  const headings = texts.filter(text =>
    /^(?:l[ée]gendes?|d[ée]tail type)(?:$|[\s:–—-])/iu.test(text.str.trim())
  ).map(text => ({ ...text, axes: textFrame(text.angle) }));
  return (point: Point) => headings.find(heading => {
    const dx = point.x - heading.x, dy = point.y - heading.y;
    const along = heading.axes.along(dx, dy), up = heading.axes.up(dx, dy);
    return along >= -heading.height && along <= Math.max(heading.width, 14 * heading.height)
      && up >= -4 * heading.height && up <= heading.height;
  });
}
