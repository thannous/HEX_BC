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
import { MATERIALS } from "../trade-keys";
import { isNetworkToken, printedSize } from "../vectors/vocabulary";
import { readPageRisers } from "../vectors/pipeline";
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
  const fullCode = /^[A-Z][A-Z0-9]{0,7}(?=[\s.-]|$)/u.exec(clean)?.[0];
  const code = fullCode && codes.has(fullCode) ? fullCode : head?.[1];
  const nature = code && (codes.get(code) ?? (isNetworkToken(code) ? code : null));
  const rest = code ? clean.slice(code.length) : "";
  // The register's identifiers: 1 to 6 letters or digits. Without a digit, only a dot delimits one: « EU PVC » and
  // « EU-EV » carry no number.
  const id = /^(\s*\.\s*|[\s-]*)([A-Z0-9]{1,6})(?![A-Z\d])/u.exec(rest);
  const number = id && (id[1].includes(".") || /\d/u.test(id[2])) ? id[2] : null;
  const diameter = /(?:\b(DN)|([Ø⌀]))\s*(\d{1,4})\b/u.exec(clean);
  return {
    nature: nature ?? "?",
    number: nature ? number : null,
    diameter: diameter ? (diameter[1] ? "DN " : "Ø") + diameter[3] : null,
    material: /\b(PVC|PEHD|PER|CUIVRE|ACIER|FONTE|INOX|MULTICOUCHE)\b/u.exec(clean)?.[1] ?? null,
  };
}

/** The nature a network's name gives in the rubric: letters and digits, 8 at most (« EU/EV » : EUEV). */
const natureOf = (fluid: string) =>
  fluid.normalize("NFD").toUpperCase().replace(/[^A-Z0-9]/gu, "").slice(0, 8) || "?";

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
  const symbols: { kind: Passage["kind"]; tip: Point; tail: Point; shaft?: number }[] = rings.map(({ centre }) => ({
    kind: "ring",
    tip: centre,
    tail: centre,
  }));
  const seen = new Set<string>();
  // A filled CAD arrowhead can cover the end of the shaft: the stroke stops at the base of its triangle.
  for (const [pathId, path] of extraction.paths.entries()) {
    if (
      !path.closed ||
      path.count !== 4 ||
      model.pathSegment[pathId] < 0 ||
      model.segmentNearWhite[model.pathSegment[pathId]]
    )
      continue;
    const points = Array.from({ length: 3 }, (_, i) => ({
      x: extraction.points[2 * (path.start + i)],
      y: extraction.points[2 * (path.start + i) + 1],
    }));
    const base = points
      .map((a, i) => ({ a, b: points[(i + 1) % 3], tip: points[(i + 2) % 3] }))
      .sort((l, r) => distance(l.a, l.b) - distance(r.a, r.b))[0];
    const mid = { x: (base.a.x + base.b.x) / 2, y: (base.a.y + base.b.y) / 2 };
    const depth = distance(mid, base.tip),
      width = distance(base.a, base.b);
    if (
      depth < 2 ||
      depth > 13 ||
      width < 1 ||
      width > 1.3 * depth ||
      Math.abs(distance(base.a, base.tip) - distance(base.b, base.tip)) > 0.3 * width
    )
      continue;
    for (const j of index.near(mid, 2)) {
      const line = segments[j],
        length = segmentLength(line);
      const ink = extraction.groups[path.group],
        shaft = extraction.groups[raw[j].style];
      if (ink.color !== shaft.color || ink.layer !== shaft.layer || length < 8 || length > 160) continue;
      const ends = [
        { x: line.x0, y: line.y0 },
        { x: line.x1, y: line.y1 },
      ].sort((a, b) => distance(a, mid) - distance(b, mid));
      if (
        distance(ends[0], mid) > 2 ||
        Math.min(Math.abs(line.x1 - line.x0), Math.abs(line.y1 - line.y0)) < 0.1 * length
      )
        continue;
      const alignment =
        ((ends[1].x - mid.x) * (mid.x - base.tip.x) + (ends[1].y - mid.y) * (mid.y - base.tip.y)) /
        (distance(ends[1], mid) * depth);
      const key = [Math.round(base.tip.x * 2), Math.round(base.tip.y * 2)].join("/");
      if (alignment > 0.98 && !seen.has(key)) {
        symbols.push({ kind: "arrow", tip: base.tip, tail: ends[1], shaft: j });
        seen.add(key);
      }
    }
  }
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
        symbols.push({ kind: "arrow", tip, tail, shaft: i });
        seen.add(key);
      }
    }
  }
  const codes = new Map(vocabulary);
  for (const code of extensions) codes.set(code, code);
  const keep = labelKeep(extraction);
  const labels = labelPageReadable(extraction, extraction)
    ? labelLines(extraction.texts).map(({ line, stack }) => {
        const end = {
          x: line.x + line.width * Math.cos(line.angle),
          y: line.y + line.width * Math.sin(line.angle),
        };
        return {
          line,
          stack,
          baseline: { x0: line.x, y0: line.y, x1: end.x, y1: end.y },
          parsed: readLabel(line.str, codes),
        };
      })
    : [];
  const labelIndex = new SegmentIndex(
    labels.map((l) => l.baseline),
    extraction.width,
  );
  const candidates: Passage[] = [];
  for (const symbol of symbols) {
    check();
    const { tip, tail, kind } = symbol;
    if (!keep(tip)) continue;
    const nearby = [...new Set([...labelIndex.near(tip, 20), ...labelIndex.near(tail, 20)])]
      .map((i) => labels[i])
      .flatMap(({ line, stack, baseline, parsed }) => {
        const tipGap = distanceToSegment(tip, baseline),
          tailGap = distanceToSegment(tail, baseline);
        const gap = Math.min(tipGap, tailGap);
        if (gap > Math.min(20, Math.max(8, line.height * 2))) return [];
        // A label running alongside a continuous pipe through the crossing belongs to that pipe.
        const inline = index
          .near(tip, 4)
          .some(
            (j) =>
              j !== symbol.shaft &&
              segmentLength(segments[j]) > 32 &&
              distanceToSegment(tip, segments[j]) <= 3 &&
              orientationGap(orientation(segments[j]), line.angle) < 0.12,
          );
        return [
          {
            gap,
            inline,
            line,
            stack,
            parsed,
            byHead: kind === "arrow" && tipGap + 3 < tailGap,
          },
        ];
      })
      // A stacked label (« EU.3 » above « PVC Ø100 ») is one label: read its joined text, never its lines against it.
      .filter((l, _, all) => !l.stack || !all.some((o) => o.stack === l.stack && o.line.str.length > l.line.str.length))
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
  // Where the sheet draws its risers at their true width, their circles and tags name them. Of the symbols, only a
  // numbered one away from them still tells something: the others are drops, elbows and arrows of anything else.
  const risers = readPageRisers(model).filter(({ up, down }) => up || down);
  check();
  if (!risers.length) return candidates;
  return [
    ...risers.map(({ x, y, fluid, dn, notation, material, up, down }): Passage => ({
      kind: "circle",
      up,
      down,
      point: { x, y },
      framePoint: projectSheetPoint(affine(frame), { x, y }),
      label: null,
      nature: natureOf(fluid ?? ""),
      number: null,
      diameter: printedSize(dn, notation),
      material: material && (MATERIALS[material].aliases[0]?.toUpperCase() ?? material),
      warning: null,
    })),
    ...candidates.filter((p) => p.number && !risers.some((riser) => distance(riser, p.point) <= 20)),
  ];
}
