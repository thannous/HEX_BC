import { labelKeep, labelLines, labelPageReadable } from "../count-mark-labels";
import { VERTICAL_NATURES } from "../vertical-register";
import type { VectorPageExtraction } from "../vectors/extraction";
import {
  SegmentIndex,
  distanceToSegment,
  orientation,
  orientationGap,
  segmentLength,
  type Point,
} from "../vectors/geometry";
import { BAND_MAX_PT } from "../vectors/measure-tolerances";
import { buildPageModel } from "../vectors/page-model";
import { withoutTerminalSymbols, type TerminalMark } from "../vectors/terminal-symbols";
import { affine, type Frame } from "./frame";
import { projectSheetPoint } from "../sheet-assembly";
import type { Passage } from "./detection-model";

const vocabulary = new Map([
  ...VERTICAL_NATURES.map(({ code }) => [code, code] as const),
  ["BOUCLAGE", "BOUCLAGE"],
  ["VP", "VP"],
  ["DESENFUMAGE", "DESENF"],
  ["GAZ", "GAZ"],
  ["CHAUFFAGE", "CHAUF"],
]);
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
function readLabel(text: string, codes: Map<string, string>) {
  const clean = text.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().trim();
  const head = /^([A-Z]+)(?=[\s.\d-]|$)/u.exec(clean);
  const nature = head && codes.get(head[1]);
  const rest = head ? clean.slice(head[0].length) : "";
  const number = /^[\s.\-]*([A-Z]?\d{1,5})(?![A-Z\d])/u.exec(rest)?.[1] ?? null;
  const diameter = /(?:\b(DN)|([Ø⌀]))\s*(\d{1,4})\b/u.exec(clean);
  return {
    nature: nature ?? "?",
    number: nature ? number : null,
    diameter: diameter ? (diameter[1] ? "DN " : "Ø") + diameter[3] : null,
    material: /\b(PVC|PEHD|PER|CUIVRE|ACIER|FONTE|INOX|MULTICOUCHE)\b/u.exec(clean)?.[1] ?? null,
  };
}

/** Visible geometry only. Two short wings on opposite sides of the same oblique leader
 * identify an arrowhead, including the sides of a filled triangle. Ink colour has no semantic meaning. */
export function detectPassages(
  extraction: VectorPageExtraction,
  frame: Frame,
  extensions: string[] = [],
  check = () => {},
) {
  const model = buildPageModel(extraction);
  const raw = model.segments.flatMap((segment, i) =>
    model.segmentNearWhite[i]
      ? []
      : [
          {
            segment,
            style: model.segmentStyle[i],
            network: null,
            candidates: [],
          },
        ],
  );
  const segments = raw.map(({ segment }) => segment);
  const index = new SegmentIndex(segments, extraction.width);
  const rings: TerminalMark[] = [];
  withoutTerminalSymbols(raw, extraction.groups, BAND_MAX_PT, rings);
  const symbols: { kind: Passage["kind"]; tip: Point; tail: Point }[] = rings.map(({ centre }) => ({
    kind: "ring",
    tip: centre,
    tail: centre,
  }));
  const seen = new Set<string>();
  for (const [i, line] of segments.entries()) {
    if (i % 512 === 0) check();
    const length = segmentLength(line);
    if (length < 8 || length > 160 || Math.min(Math.abs(line.x1 - line.x0), Math.abs(line.y1 - line.y0)) < length * 0.1)
      continue;
    const ends = [
      { x: line.x0, y: line.y0 },
      { x: line.x1, y: line.y1 },
    ];
    for (const [side, tip] of ends.entries()) {
      const tail = ends[1 - side],
        ux = (tail.x - tip.x) / length,
        uy = (tail.y - tip.y) / length;
      let left = false,
        right = false;
      for (const j of index.near(tip, 2)) {
        const s = segments[j];
        const stroke = extraction.groups[raw[j].style],
          shaft = extraction.groups[raw[i].style];
        if (j === i || stroke.color !== shaft.color || stroke.layer !== shaft.layer) continue;
        const a = { x: s.x0, y: s.y0 },
          b = { x: s.x1, y: s.y1 };
        const far = distance(a, tip) < distance(b, tip) ? b : a;
        if (Math.min(distance(a, tip), distance(b, tip)) > 1.5) continue;
        const dx = far.x - tip.x,
          dy = far.y - tip.y,
          along = dx * ux + dy * uy,
          cross = ux * dy - uy * dx;
        if (
          along < 1 ||
          along > Math.min(13, length * 0.75) ||
          Math.abs(cross) < along * 0.15 ||
          Math.abs(cross) > along * 1.1
        )
          continue;
        if (cross > 0) left = true;
        else right = true;
      }
      const key = [Math.round(tip.x * 2), Math.round(tip.y * 2)].join("/");
      if (left && right && !seen.has(key)) {
        symbols.push({ kind: "arrow", tip, tail });
        seen.add(key);
      }
    }
  }
  const codes = new Map(vocabulary);
  for (const code of extensions) codes.set(code, code);
  const keep = labelKeep(extraction);
  const labels = labelPageReadable(extraction, extraction)
    ? labelLines(extraction.texts).map(({ line }) => {
        const end = {
          x: line.x + line.width * Math.cos(line.angle),
          y: line.y + line.width * Math.sin(line.angle),
        };
        return {
          line,
          baseline: { x0: line.x, y0: line.y, x1: end.x, y1: end.y },
          parsed: readLabel(line.str, codes),
        };
      })
    : [];
  const candidates: Passage[] = [];
  for (const symbol of symbols) {
    check();
    const { tip, tail, kind } = symbol;
    if (!keep(tip)) continue;
    const nearby = labels
      .flatMap(({ line, baseline, parsed }) => {
        const tipGap = distanceToSegment(tip, baseline),
          tailGap = distanceToSegment(tail, baseline);
        const gap = Math.min(tipGap, tailGap);
        if (gap > Math.min(20, Math.max(8, line.height * 2))) return [];
        // A label running alongside a continuous pipe through the crossing belongs to that pipe.
        const inline = index
          .near(tip, 4)
          .some(
            (j) =>
              segmentLength(segments[j]) > 32 &&
              distanceToSegment(tip, segments[j]) <= 3 &&
              orientationGap(orientation(segments[j]), line.angle) < 0.12,
          );
        return [
          {
            gap,
            inline,
            line,
            parsed,
            byHead: kind === "arrow" && tipGap + 3 < tailGap,
          },
        ];
      })
      .sort((a, b) => a.gap - b.gap);
    const first = nearby[0];
    const ambiguous = first && nearby.some((l, i) => i > 0 && l.gap <= first.gap + 3 && l.line.str !== first.line.str);
    const label = first && !ambiguous && !first.inline ? first : null;
    const point = label?.byHead ? tail : tip;
    if (point.x < 0 || point.y < 0 || point.x > extraction.width || point.y > extraction.height) continue;
    candidates.push({
      kind,
      point,
      framePoint: projectSheetPoint(affine(frame), point),
      label: first?.line.str ?? null,
      ...(label?.parsed ?? readLabel("", codes)),
      warning: ambiguous
        ? "Plusieurs libellés proches"
        : first?.inline
          ? "Libellé possible de conduite horizontale"
          : label?.byHead
            ? "Sens de la flèche à vérifier"
            : !label
              ? "Sans libellé"
              : null,
    });
  }
  return candidates;
}
