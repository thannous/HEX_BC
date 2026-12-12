import { z } from "zod";

// A recording describes only gestures inside this synthetic plan. Never accept arbitrary locators, URLs,
// text, key codes, paths or executable instructions from a replay file. Origin at the top left of the sheet.
const unit = z.number().min(0).max(1);
export const contact = z.object({ x: unit, y: unit, by: z.enum(["pen", "mouse"]) }).strict();
export const scenario = z
  .object({
    version: z.literal(1),
    fixture: z.literal("atelier-plomberie"),
    screen: z.enum(["desktop", "portrait", "landscape"]).default("desktop"),
    vertices: z.array(contact).min(2).max(32),
    label: contact,
    resume: z.enum(["button", "shortcut"]),
    length: z.string().regex(/^\d{1,5},\d{2} m$/),
  })
  .strict();

export type Contact = z.infer<typeof contact>;
export type Scenario = z.infer<typeof scenario>;
export const reference: Scenario = {
  version: 1,
  fixture: "atelier-plomberie",
  screen: "desktop",
  vertices: [
    [140, 334],
    [655, 334],
    [655, 310],
    [854, 310],
    [854, 260],
  ].map(([x, y]) => ({ x: x / 1000, y: y / 700, by: "pen" })),
  label: { x: 0.801, y: 392 / 700, by: "pen" },
  resume: "shortcut",
  length: "11,58 m",
};

const rectangle = z.object({ x: z.number(), y: z.number(), w: z.number().nonnegative(), h: z.number().nonnegative() });
export type Box = z.infer<typeof rectangle>;
const point = z.object({ x: z.number(), y: z.number() });
export type Point = z.infer<typeof point>;
export const reading = z.object({
  page: z.number(),
  tool: z.string(),
  poste: z.number(),
  retained: z.number(),
  sheet: rectangle,
  viewport: rectangle,
  palette: rectangle.nullable(),
  draft: z.array(point),
  saved: z.array(z.array(point)),
  length: z.string(),
  scale: z.string(),
  marks: z.array(z.object({ id: z.string(), kind: z.string(), box: rectangle, selected: z.boolean(), angle: z.number() })),
  hit: z.object({ x: z.number(), y: z.number(), target: z.string() }).nullable(),
});
export type Reading = z.infer<typeof reading>;

const outcome = z.object({ label: z.string(), expected: z.string(), actual: z.string(), ok: z.boolean() });
export type Check = z.infer<typeof outcome>;
export const checkpoint = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string(),
  view: reading,
  checks: z.array(outcome),
  screenshot: z.string(),
});
export type Checkpoint = z.infer<typeof checkpoint>;
export const report = z.object({
  version: z.literal(1),
  scenario: scenario.nullable(),
  checkpoints: z.array(checkpoint),
  completed: z.boolean(),
  step: z.string(),
});
export type Report = z.infer<typeof report>;

export function equal(label: string, expected: string | number, actual: string | number): Check {
  return { label, expected: String(expected), actual: String(actual), ok: expected === actual };
}

export function intact(before: Point[], after: Point[]) {
  // Compare ordered coordinates in PDF points. The rounding allowance is well below one screen pixel at fit.
  const count = equal("Sommets", before.length, after.length);
  const distances = before.map((v, i) => (after[i] ? Math.hypot(v.x - after[i].x, v.y - after[i].y) : Infinity));
  const index = distances.findIndex((distance) => distance > 0.05);
  const position = (v?: Point) => (v ? [v.x, v.y].map((n) => n.toFixed(2)).join(" × ") : "absent");
  if (index >= 0)
    return [
      count,
      {
        label: "Position du sommet " + (index + 1),
        expected: position(before[index]),
        actual: position(after[index]),
        ok: false,
      },
    ];
  if (!count.ok || !before.length) return [count];
  const max = Math.max(...distances);
  return [
    count,
    {
      label: "Écart maximal des sommets dans l’ordre",
      expected: "≤ 0,05 pt PDF",
      actual: max.toFixed(3).replace(".", ",") + " pt PDF",
      ok: max <= 0.05,
    },
  ];
}

export function unchangedMarks(before: Reading, after: Reading) {
  const identity = (v: Reading) =>
    v.marks
      .map((m) => m.kind + "-" + m.id)
      .sort()
      .join(",");
  const same = identity(before) === identity(after);
  return [
    equal("Nombre de marques", before.marks.length, after.marks.length),
    equal("Identité des marques", "conservée", same ? "conservée" : "modifiée"),
  ];
}

export function overlap(a: Box, b: Box) {
  return (
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  );
}

export function margins(view: Reading, mark: Box) {
  const gap = Math.min(
    ...[view.viewport, view.sheet].flatMap((b) => [
      mark.x - b.x,
      mark.y - b.y,
      b.x + b.w - mark.x - mark.w,
      b.y + b.h - mark.y - mark.h,
    ]),
  );
  return {
    label: "Marge minimale",
    expected: "≥ 0 px",
    actual: gap.toFixed(1) + " px",
    ok: mark.w > 0 && mark.h > 0 && gap >= 0,
  };
}

export function clearSelection(view: Reading): Check {
  const selected = view.marks.find((m) => m.selected && m.kind === "text");
  if (!selected || !view.palette || !view.palette.w || !view.palette.h || !selected.box.w || !selected.box.h)
    return equal("Sélection et palette", "visibles", "absentes");
  if (!margins(view, selected.box).ok || !margins({ ...view, sheet: view.viewport }, view.palette).ok)
    return equal("Sélection et palette", "visibles", "hors champ");
  const area = overlap(selected.box, view.palette);
  return { label: "Texte masqué par la palette", expected: "0 px²", actual: Math.ceil(area) + " px²", ok: area === 0 };
}

// Identifiers are new on every seed. Compare like-for-like anchors on the sheet instead of session IDs.
const locations = (v: Reading) =>
  v.marks
    .map((m) => ({
      kind: m.kind,
      angle: m.angle,
      x: (m.box.x + m.box.w / 2 - v.sheet.x) / v.sheet.w,
      y: (m.box.y + m.box.h / 2 - v.sheet.y) / v.sheet.h,
    }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.x - b.x || a.y - b.y);

function samePositions(before: Reading, after: Reading) {
  const next = locations(after);
  return (
    before.marks.length === next.length &&
    locations(before).every(
      (m, i) =>
        m.kind === next[i].kind &&
        m.angle === next[i].angle &&
        Math.abs(m.x - next[i].x) < 0.002 &&
        Math.abs(m.y - next[i].y) < 0.002,
    )
  );
}

export function compare(before: Reading, after: Reading) {
  return [
    equal("Feuille", before.page, after.page),
    equal("Poste", before.poste, after.poste),
    equal("Outil", before.tool, after.tool),
    equal("Échelle", before.scale, after.scale),
    equal("Longueur", before.length, after.length),
    ...intact(before.draft, after.draft),
    equal("Nombre de tracés", before.saved.length, after.saved.length),
    ...before.saved.flatMap((points, i) => intact(points, after.saved[i] ?? [])),
    equal("Marques", before.marks.length, after.marks.length),
    equal(
      "Position et type des marques, rotation comprise",
      "conservés",
      samePositions(before, after) ? "conservés" : "modifiés",
    ),
    equal("Cible", before.hit?.target ?? "aucune", after.hit?.target ?? "aucune"),
    equal("Quantités retenues", before.retained, after.retained),
  ];
}
