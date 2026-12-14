import type { DrawnStrokes, DrawnStrokeStyle } from "./drawn-strokes";
import type { VectorText } from "../vectors/extraction";
import { boxContains, distanceToSegment, SegmentIndex, type Box, type Point, type Segment } from "../vectors/geometry";
import { sampleHeading } from "../vectors/sample-heading";
import { findCotes, parseCote } from "../vectors/scale";
import { normalizeToken, parsePipeLabel } from "../vectors/vocabulary";

type Line = { points: readonly Point[]; style: DrawnStrokeStyle };
export type ExclusionReader = (line: Line) => string | null;

function label(text: string) {
  const name = normalizeToken(text).trim();
  if (/^LEGENDES?\b/.test(name)) return "Légende";
  if (/^CARTOUCHE\b/.test(name)) return "Cartouche";
  if (/^(?:DETAILS?|AGRANDISSEMENT|SYNOPTIQUE)\b/.test(name)) return "Vue de détail ou de recoupement";
  if (/^(?:COTES?|COTATIONS?|DIMENSIONS?)\b/.test(name)) return "Cotation";
  return null;
}

// Only a closed rectangular subpath with an explicit heading can set aside its contents.
// A border alone, a short stroke or a disconnected pipe is never a reason to remove work.
function titledFrames(strokes: DrawnStrokes, texts: readonly VectorText[]) {
  const headings = texts.filter(t => label(t.str) || /^(?:échelle|echelle|indice|format)\b/i.test(t.str.trim()));
  const frames: { box: Box; reason: string }[] = [];
  if (!headings.length) return frames;
  const { segments: s, subpathOf: path, pageSize } = strokes;
  for (let i = 0; i + 3 < strokes.count && frames.length < 128; i++) {
    if (path[i] !== path[i+3] || path[i-1] === path[i] || path[i+4] === path[i]) continue;
    const a = i * 4;
    const box = { x0: Math.min(s[a], s[a+8]), y0: Math.min(s[a+1], s[a+9]),
      x1: Math.max(s[a], s[a+8]), y1: Math.max(s[a+1], s[a+9]) };
    const area = (box.x1 - box.x0) * (box.y1 - box.y0);
    if (!area || area > pageSize.width * pageSize.height * 0.4) continue;
    if (![0, 4, 8, 12].every(offset => {
      const k = a + offset, next = a + (offset + 4) % 16;
      return (s[k] === s[k+2] || s[k+1] === s[k+3]) && s[k+2] === s[next] && s[k+3] === s[next+1];
    })) continue;
    const inside = headings.filter(t => boxContains(box, t));
    const reason = inside.find(t => label(t.str));
    const stamp = inside.some(t => /indice/i.test(t.str)) && inside.some(t => /[ée]chelle/i.test(t.str))
      && inside.some(t => /format/i.test(t.str));
    if (reason || stamp) frames.push({ box, reason: reason ? label(reason.str)! : "Cartouche" });
  }
  return frames;
}

export function drawnExclusion(strokes: DrawnStrokes, texts: readonly VectorText[]): ExclusionReader {
  const heading = sampleHeading(texts);
  const frames = titledFrames(strokes, texts);
  const dimensions: Segment[] = [];
  // Reuse the scale reader's two ticks + centred number. Only geometry is used here, never its computed scale.
  if (strokes.count <= 30_000 && texts.length <= 3_000 && texts.some(t => parseCote(t.str))) {
    const s = strokes.segments;
    const segments = Array.from({ length: strokes.count }, (_, i) =>
      ({ x0: s[4*i], y0: s[4*i+1], x1: s[4*i+2], y1: s[4*i+3] }));
    const pipes = texts.filter(t => parsePipeLabel(t.str).network);
    findCotes([...texts], new SegmentIndex(segments, strokes.pageSize.width), 1, ([a, b]) => {
      const line = { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
      // A pipe can carry its own dimension. Its network label keeps it measurable.
      if (!pipes.some(t => distanceToSegment(t, line) < 3 * t.height)) dimensions.push(line);
      return false;
    });
  }
  return ({ points, style }) => {
    if (!points.length) return null;
    const layer = style.layer && label(style.layer);
    if (layer) return layer;
    const title = heading(points[0]);
    if (title && points.every(point => heading(point) === title)) return label(title.str);
    const frame = frames.find(f => points.every(p => boxContains(f.box, p)));
    if (frame) return frame.reason;
    if (dimensions.some(line => points.every(p => distanceToSegment(p, line) < 0.25))) return "Cotation";
    return null;
  };
}
