import {
  editableRegister,
  emptyRun,
  frenchMetres,
  nextVerticalNumbers,
  normalizeVerticalNature,
  normalizeVerticalNumber,
  runQuantities,
  spellingKey,
  verticalRouteIssue,
  type EditableRegister,
  type StoredVertical,
  type StoredVerticalRegister,
  type VerticalLevel,
} from "../vertical-register";
import { markRadiusPt, OFFSET_LIMIT_M, STRAIGHT_LIMIT_M, type LocatedPassage } from "./chain-passages";
import { DEFAULT_HEIGHT_NOTE, DEFAULT_LEVEL_HEIGHT_M, riserRuns, riserSpec, type RiserChain, type RiserRun } from "./chain-risers";
import { pointsToMetres } from "../vectors/geometry";
import type { Point } from "./frame";
import { calageOf, type Mark, type Reperage, type RiserHeights } from "./model";

// What the detected risers become in « Liaisons verticales », where the estimator may already have typed or marked them.
// A level is counted when a tronçon gives its metres. A riser adds the levels no tronçon reaches, and never touches an
// existing one. Whatever else reaches a level, or may be the same column under another name, is asked, not guessed.

type Frame = { id: string; frame_denominator: number | null };
/** What the estimator holds when the risers are read: the plan, the rubric of the same generation, every riser read. */
export type RiserContext = {
  data: Reperage;
  register: StoredVerticalRegister;
  read: readonly RiserChain[];
  frame: Frame;
};
export type RiserEntry = {
  name: string;
  vertical: StoredVertical | null;
  /** The tronçons it adds, for the levels its vertical does not count yet. */
  runs: RiserRun[];
  /** « SS2 → R+1 »: the levels it adds, or those it crosses when it adds none. */
  levels: string;
  /** The circles to mark: one above the other, none marked yet. */
  passages: LocatedPassage[];
  done: boolean;
  /** Why it cannot be added. */
  blocked: string | null;
  /** What to check before adding it. */
  questions: string[];
};

/** A pipe tagged « EU/EV » is typed EU, EV or EUV in the rubric. */
const sameWater = (a: string, b: string) => a === b || ([a, b].includes("EUV") && [a, b].every((nature) => /^E(U|V|UV)$/.test(nature)));
const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const nameOf = (v: Pick<StoredVertical, "nature" | "number">) => v.nature + "." + v.number;
/** « EU.1, EU.2, EU.3… » */
const someNames = (verticals: readonly StoredVertical[]) =>
  [...new Set(verticals.map(nameOf))].slice(0, 3).join(", ") + (verticals.length > 3 ? "…" : "");
const ranksOf = (levels: readonly VerticalLevel[]) => new Map(levels.map((level) => [level.id, level.rank]));

/** What a vertical says of a level it reaches; `missing`: what to complete in the rubric, when one thing says it all. */
type Reach = { state: (typeof REACHES)[number]; missing?: string };
/**
 * « counted »: a tronçon gives the metres of the level, up to a floor of the stack or the ceiling of its last level.
 * « open »: one reaches it without saying how far or without a height, or the levels undid the route, which the rubric
 * leaves out whole. « loose »: metres without any level. « blank »: neither level nor metres. Null: nothing reaches it.
 */
const REACHES = ["counted", "open", "loose", "blank"] as const;
function reachOf(vertical: StoredVertical, levels: readonly VerticalLevel[]) {
  const known = new Map(levels.map((level) => [level.id, level]));
  const { runs } = editableRegister({ shafts: [], verticals: [vertical] }).verticals[0];
  const undone = verticalRouteIssue(runs, known) !== null;
  const spans = runs.map((run) => {
    const bottom = known.get(run.bottom.level_id ?? ""), top = known.get(run.top.level_id ?? "");
    const last = !!bottom && !levels.some((level) => level.building === bottom.building && level.rank === bottom.rank + 1);
    const counts = runQuantities(run, known).length !== null, typed = run.typed_height_m;
    const reach = (): Reach => {
      if (!bottom && !top) return { state: counts ? "loose" : "blank" };
      if (!bottom || !counts) return { state: "open" };
      if (!top && !last) return { state: "open", missing: `${frenchMetres(typed!)} m saisis sans niveau haut. Choisissez-le dans la rubrique.` };
      // The default was written for the levels of that day; a height the estimator typed holds whatever comes between.
      const floors = (top?.rank ?? bottom.rank + 1) - bottom.rank;
      if (byDefault(run) && typed !== floors * DEFAULT_LEVEL_HEIGHT_M)
        return { state: "open", missing: `${frenchMetres(typed!)} m par défaut pour ${floors} ${floors > 1 ? "niveaux" : "niveau"}. Corrigez la hauteur ou son motif dans la rubrique.` };
      return { state: "counted" };
    };
    return { building: (bottom ?? top)?.building, from: bottom?.rank ?? -Infinity, to: top?.rank ?? Infinity, reach: reach() };
  });
  return ({ building, rank }: Pick<VerticalLevel, "building" | "rank">): Reach | null => {
    const near = spans.filter((span) => (span.building ?? building) === building);
    if (undone && near.length) return { state: "open" };
    const here = near.filter((span) => span.from <= rank && rank < span.to).map((span) => span.reach);
    return REACHES.flatMap((state) => here.find((reach) => reach.state === state) ?? [])[0] ?? null;
  };
}
/** A height the confirmation wrote, not the estimator. */
const byDefault = (run: { typed_height_m: number | null; extra_note: string | null }) =>
  run.typed_height_m !== null && run.typed_height_m % DEFAULT_LEVEL_HEIGHT_M === 0 && !!run.extra_note?.includes(DEFAULT_HEIGHT_NOTE);
const reachesOf = ({ verticals, levels }: StoredVerticalRegister) => new Map(verticals.map((v) => [v, reachOf(v, levels)]));

const placedOn = (data: Pick<Reperage, "marks">, frame: Frame) => data.marks.filter((mark) => !mark.replace && mark.frame_id === frame.id);

/** `on`: on this very circle. `beside`: a click near it, and near no other circle of its network. `asked`: may be another's. */
type Claims = Record<"on" | "beside" | "asked", Mark[]>;
/** The marks of the plan by the circle they point at. One on a circle of its network says nothing of its neighbours in the shaft. */
function claimsOf({ data, register, read, frame }: RiserContext) {
  const circles = read.flatMap((c) => c.passages);
  const verticals = new Map(register.verticals.map((v) => [v.id, v]));
  const claims = new Map<LocatedPassage, Claims>(circles.map((p) => [p, { on: [], beside: [], asked: [] }]));
  for (const mark of placedOn(data, frame)) {
    const around = circles
      .filter((p) => p.level.id === mark.level_id && gap(p.framePoint, mark) <= markRadiusPt(frame.frame_denominator))
      .sort((left, right) => gap(left.framePoint, mark) - gap(right.framePoint, mark));
    const vertical = verticals.get(mark.vertical_id);
    const own = around.filter((p) => p.nature === vertical?.nature);
    const on = own.filter((p) => gap(p.framePoint, mark) <= markRadiusPt(frame.frame_denominator, true));
    // Two pipes of a network may share a shaft, and only one of them be drawn as a circle: their diameters tell them apart.
    const alone = own.length === 1 && !otherwiseTyped(vertical!, { material: null, diameter: own[0].diameter });
    const [how, whose] = on.length ? (["on", on] as const) : alone ? (["beside", own] as const) : (["asked", own.length ? own : around.slice(0, 1)] as const);
    for (const p of whose) claims.get(p)![how].push(mark);
  }
  return claims;
}

/** The vertical's diameters or materials when none is what the plan prints: « PVC DN 125 ». */
function otherwiseTyped({ runs }: StoredVertical, { material, diameter }: Pick<LocatedPassage, "material" | "diameter">) {
  const differs = (kind: "material" | "diameter", read: string | null) => {
    const typed = runs.flatMap((run) => (run[kind] ? spellingKey(run[kind], kind) : [])), key = read && spellingKey(read, kind);
    // « PVC » is « PVC HTA » said in short, DN 10 is not DN 100.
    return !!key && typed.length > 0 && !typed.some((own) => own === key || (kind === "material" && (own.startsWith(key) || key.startsWith(own))));
  };
  if (!differs("material", material) && !differs("diameter", diameter)) return null;
  return [...new Set(runs.map((run) => [run.material, run.diameter].filter(Boolean).join(" ")))].join(", ");
}

/**
 * The number of each riser: that of the vertical marked at one of its circles, or at its very spot on another level when
 * it counts this one or stands next to it; else, for a counted one, the next free one. `taken`: names other proposals carry.
 */
export function numberRisers(chains: readonly RiserChain[], context: Omit<RiserContext, "read">, taken: readonly string[] = []): RiserChain[] {
  const { data, register, frame } = context;
  const claims = claimsOf({ ...context, read: chains });
  const ranks = ranksOf(register.levels), reaches = reachesOf(register), placed = placedOn(data, frame);
  const numbered = chains.map((c) => {
    const claimed = (how: keyof Claims, own = c) => own.passages.flatMap((p) => claims.get(p)![how]);
    // A vertical that stands on the circle of another riser of these levels is that riser, however near this one is.
    const others = new Set(chains.filter((o) => o !== c && o.passages.some((p) => c.passages.some((q) => q.level.id === p.level.id)))
      .flatMap((o) => claimed("on", o)).map((mark) => mark.vertical_id));
    const here = [...claimed("on"), ...claimed("beside").filter((mark) => !others.has(mark.vertical_id))][0];
    const column = register.verticals.find((v) => v.nature === c.nature && c.passages.some((p) =>
      placed.some((mark) => mark.vertical_id === v.id && mark.level_id !== p.level.id && gap(mark, p.framePoint) <= markRadiusPt(frame.frame_denominator, true)
        && (reaches.get(v)!(p.level)
          || (Math.abs(ranks.get(mark.level_id)! - p.level.rank) === 1 && !otherwiseTyped(v, { material: null, diameter: p.diameter }))))
      && !placed.some((mark) => mark.vertical_id === v.id && mark.level_id === p.level.id)));
    return { ...c, number: (here ? register.verticals.find((v) => v.id === here.vertical_id) : column)?.number ?? null };
  });
  giveNumbers(numbered.filter((c) => c.runs.length && !c.number), [...register.verticals.map(nameOf), ...taken]);
  return numbered;
}

/** Gives each the next free number of its network, beside these names. */
export function giveNumbers(risers: readonly Pick<RiserChain, "nature" | "number">[], names: readonly string[]) {
  const known = names.map((name) => ({ nature: name.split(".")[0], number: name.split(".")[1] ?? "" }));
  for (const nature of new Set(risers.map((c) => c.nature))) {
    const fresh = risers.filter((c) => c.nature === nature);
    nextVerticalNumbers(known, nature, fresh.length).forEach((number, i) => (fresh[i].number = number));
  }
}

/** What each riser adds to the rubric under the number it carries, beside the others of the list. */
export function riserEntries(risers: readonly RiserChain[], context: RiserContext): RiserEntry[] {
  const { data, register, frame } = context;
  const claims = claimsOf(context), placed = placedOn(data, frame), reaches = reachesOf(register);
  const near = markRadiusPt(frame.frame_denominator), spot = markRadiusPt(frame.frame_denominator, true);
  const levels = new Map(register.levels.map((level) => [level.id, level]));
  const verticalOf = (c: RiserChain) => register.verticals.find((v) => v.nature === c.nature && v.number === c.number) ?? null;
  // A vertical has one mark per level.
  const marks = new Map(data.marks.map((mark) => [mark.vertical_id + mark.level_id, mark])), here = new Set(placed);
  const markOf = (v: StoredVertical | null, p: LocatedPassage) => v && marks.get(v.id + p.level.id);
  const crossedBy = (c: RiserChain) => c.passages.slice(0, c.crossed);
  /** How far a column may move within a level: what the writer accepts between two marks, or the offset typed on it. */
  const shiftOf = (v: StoredVertical) =>
    (near / STRAIGHT_LIMIT_M) * Math.max(OFFSET_LIMIT_M, v.runs.reduce((sum, run) => sum + run.extra_length_m, 0));
  // Where the riser arrives, its vertical may be marked where it leaves, a little further.
  const awayOf = (c: RiserChain, v = verticalOf(c)) => c.passages.find((p, i) => {
    const mark = markOf(v, p);
    return mark && !(here.has(mark) && gap(mark, p.framePoint) <= (i && i >= c.crossed ? shiftOf(v!) : near));
  });
  // Two pipes cross one level when each does from floor to ceiling at its own circle, or when they stand too far apart to
  // be one that shifts. A circle where a riser arrives, or leaves, may be the other end of this very one.
  const marksOn = (passages: (c: RiserChain) => LocatedPassage[]) =>
    new Set(context.read.flatMap(passages).flatMap((p) => (["on", "beside"] as const).flatMap((how) => claims.get(p)?.[how] ?? [])));
  const across = marksOn(crossedBy), arriving = marksOn((c) => c.passages.slice(c.crossed || 1));
  const seenOn = new Set(risers.flatMap((c) => (awayOf(c) ? [] : crossedBy(c).map((p) => verticalOf(c)?.id + p.level.id))));
  const standsApart = (v: StoredVertical, p: LocatedPassage) => {
    const mark = markOf(v, p);
    return seenOn.has(v.id + p.level.id)
      || (!!mark && here.has(mark) && (across.has(mark) || (!arriving.has(mark) && gap(mark, p.framePoint) > shiftOf(v))));
  };
  const stateOf = (v: StoredVertical, level?: Pick<VerticalLevel, "building" | "rank">) => (level && reaches.get(v)!(level)?.state) ?? "blank";
  const covers = (v: StoredVertical, level?: VerticalLevel) => ["counted", "open"].includes(stateOf(v, level));
  return risers.map((c) => {
    const { building } = c.passages[0].level;
    const vertical = verticalOf(c), reach = vertical && reaches.get(vertical)!;
    const name = c.number ? nameOf({ nature: c.nature, number: c.number }) : c.nature;
    const crossed = crossedBy(c), free = crossed.filter((p) => !reach?.(p.level));
    const [open] = crossed.flatMap((p) => { const own = reach?.(p.level); return own && own.state !== "counted" ? own : []; });
    const runs = riserRuns(free, register.levels);
    // The writer takes marks one floor above the other: those left beyond a level already marked are proposed again.
    const first = c.passages.findIndex((p) => !markOf(vertical, p)), next = c.passages.findIndex((p, i) => i > first && markOf(vertical, p));
    const passages = first < 0 ? [] : c.passages.slice(first, next < 0 ? undefined : next);

    const [taken] = c.passages.flatMap((p) => placed.flatMap((mark) => {
      const v = mark.vertical_id !== vertical?.id && mark.level_id === p.level.id && gap(mark, p.framePoint) <= spot && register.verticals.find((own) => own.id === mark.vertical_id);
      return v ? [`${nameOf(v)} est déjà repérée à cet endroit au ${p.level.level}.`] : [];
    }));
    const away = awayOf(c);
    const stale = register.revision !== data.register_revision || register.stack_revision !== data.stack_revision || c.passages.some((p) => {
      const calage = calageOf(data, p.level, p.calage);
      return calage?.id !== p.calage.id || calage.revision !== p.calage.revision || calage.review || calage.status !== "validated";
    });
    const elsewhere = vertical?.runs.some((run) => [run.bottom_level_id, run.top_level_id].some((id) => (levels.get(id ?? "")?.building ?? building) !== building));
    const done = !free.length && !open && !passages.length;
    const blocked = [
      stale && "Le repérage a changé : relancez la détection.",
      taken,
      away && awayText(name, away, markOf(vertical, away)!, frame),
      runs.length > 0 && !c.number && "Donnez-lui un numéro.",
      (!normalizeVerticalNature(c.nature) || (c.number && !normalizeVerticalNumber(c.number))) && "Nature ou numéro à corriger.",
      elsewhere && `${name} est dans un autre bâtiment.`,
      open && (open.missing ? `${name} : ${open.missing}` : `${name} est à compléter dans la rubrique : niveau, hauteur ou tracé.`),
      done && "Déjà repérée",
    ].find((text) => !!text) || null;

    const typed = vertical && free.length ? otherwiseTyped(vertical, riserSpec(c)) : null;
    const besideIds = new Set(c.passages.flatMap((p) => (["beside", "asked"] as const).flatMap((how) => claims.get(p)?.[how] ?? [])).map((mark) => mark.vertical_id));
    const beside = register.verticals.filter((v) => v !== vertical && besideIds.has(v.id));
    const ours = beside.filter((v) => v.nature === c.nature), others = beside.filter((v) => v.nature !== c.nature);
    // No floor closes the last level: a height typed up to it may already hold its own.
    const ceiling = runs.find((run) => !run.top)?.bottom;
    const typedBelow = (v: StoredVertical | null) => ceiling && v?.runs.find((run) => run.top_level_id === ceiling.id && run.typed_height_m !== null && !byDefault(run));
    // Another vertical of the network may already count a level this riser adds. They are two pipes when they stand apart on
    // a level this one crosses, or when its own vertical already covers, at its mark, a level the other covers too. The
    // nearest first.
    const known = placed.flatMap((mark) => (mark.vertical_id === vertical?.id ? (levels.get(mark.level_id) ?? []) : [])).filter((level) => covers(vertical!, level));
    const distance = (v: StoredVertical) => Math.min(...placed.flatMap((mark) => (mark.vertical_id === v.id ? free.map((p) => gap(mark, p.framePoint)) : [])));
    const doubles = register.verticals.filter((v) => v !== vertical && sameWater(v.nature, c.nature) && (free.some((p) => stateOf(v, p.level) !== "blank") || typedBelow(v))
      && !beside.includes(v) && !crossed.some((p) => standsApart(v, p)) && !known.some((level) => covers(v, level)))
      .sort((left, right) => distance(left) - distance(right) || 0);
    // The number of a row can be changed, not its network.
    const twins = doubles.filter((v) => v.nature === c.nature), cousins = doubles.filter((v) => v.nature !== c.nature), whole = typedBelow(vertical);
    const mayCount = (own: readonly StoredVertical[]) => `${someNames(own)} ${own.length > 1 ? "peuvent" : "peut"} déjà compter ces niveaux.`;
    return {
      name, vertical, runs, levels: levelsOf(runs.length ? runs : c.runs) || c.passages[0].level.level, passages, done, blocked,
      questions: [
        free.length && c.doubt ? "À vérifier : " + c.doubt : null,
        ours.length ? `Repère${ours.length > 1 ? "s" : ""} ${someNames(ours)} à côté. ${sameColumn(ours)}` : null,
        others.length ? `Repère ${someNames(others)} posé ici. ${LEAVE_OUT}` : null,
        twins.length ? `${mayCount(twins)} ${sameColumn(twins)}` : null,
        cousins.length ? `${mayCount(cousins)} ${LEAVE_OUT}` : null,
        whole ? `Les ${frenchMetres(whole.typed_height_m!)} m saisis pour ${name} comprennent-ils déjà ${ceiling!.level} ?` : null,
        typed ? `${name} est en ${typed} dans la rubrique.` : null,
      ].filter((text) => text !== null),
    };
  });
}

const LEAVE_OUT = "Si c’est la même colonne, ne l’ajoutez pas : elle est déjà dans la rubrique.";
const sameColumn = (verticals: readonly StoredVertical[]) => `Si c’est ${verticals.length > 1 ? "l’une d’elles" : "elle"}, donnez son numéro.`;

/** Its vertical is marked elsewhere on this level, and where. */
function awayText(name: string, { level, framePoint }: LocatedPassage, mark: Mark, { id, frame_denominator }: Frame) {
  if (mark.replace) return `${name} a un repère à replacer au ${level.level}.`;
  const metres = frame_denominator && mark.frame_id === id && frenchMetres(pointsToMetres(gap(mark, framePoint), frame_denominator));
  return `${name} est repérée ${metres ? `à ${metres} m de ce cercle` : "ailleurs"} au ${level.level} : déplacez son repère ou changez le numéro.`;
}

/** From each floor up to the last one named, or to the ceiling of the last level. */
function levelsOf(runs: readonly RiserRun[]) {
  const pieces: RiserRun[][] = [];
  for (const run of runs) {
    const last = pieces.at(-1);
    if (last?.at(-1)!.top?.id === run.bottom.id) last.push(run);
    else pieces.push([run]);
  }
  return pieces.map((piece) => {
    const [{ bottom }] = piece, last = piece.at(-1)!;
    if (last.top) return bottom.level + " → " + last.top.level;
    return piece.length > 1 ? bottom.level + " → " + last.bottom.level + " inclus" : bottom.level;
  }).join(", ");
}

/** The proposals that would mark the spot of an earlier one of the list, with that one: the writer refuses the second. */
export function sharedSpots<T extends { blocked: unknown; passages: readonly LocatedPassage[] }>(entries: readonly T[], frame: Frame) {
  const shared = new Map<T, T>(), marked = new Map<string, { entry: T; point: Point }[]>();
  for (const entry of entries) {
    if (entry.blocked) continue;
    for (const p of entry.passages) {
      const level = marked.get(p.level.id) ?? [];
      marked.set(p.level.id, level);
      const first = level.find(({ point }) => gap(point, p.framePoint) <= markRadiusPt(frame.frame_denominator, true));
      if (first && first.entry !== entry) shared.set(entry, first.entry);
      level.push({ entry, point: p.framePoint });
    }
  }
  return shared;
}

/** The tronçons the confirmation writes: those the row shows. */
export function riserHeights(c: RiserChain, { runs }: RiserEntry): RiserHeights[] {
  if (!runs.length || !c.number) return [];
  return [{ nature: c.nature, number: c.number, ...riserSpec(c),
    runs: runs.map(({ bottom, top, typed_height_m }) => ({ bottom: bottom.id, top: top?.id ?? null, typed_height_m })) }];
}

/** The rubric with the tronçons of the confirmed risers, each at its floor among those of its vertical. */
export function withRiserRuns(stored: StoredVerticalRegister, risers: readonly RiserHeights[]): EditableRegister {
  const ranks = ranksOf(stored.levels), register = editableRegister(stored);
  const rank = (id: string | null) => ranks.get(id ?? "") ?? -Infinity;
  const end = (id: string | null) => ({ level_id: id, label: null });
  for (const { nature, number, material, diameter, runs } of risers) {
    let vertical = register.verticals.find((v) => v.nature === nature && v.number === number);
    if (!vertical) register.verticals.push((vertical = { key: nature + "." + number, id: null, nature, number, shaft: null, note: "", runs: [] }));
    for (const { bottom, top, typed_height_m } of runs) {
      const above = vertical.runs.findIndex((run) => rank(run.bottom.level_id) > rank(bottom));
      vertical.runs.splice(above < 0 ? vertical.runs.length : above, 0, {
        ...emptyRun(end(bottom)),
        top: end(top),
        typed_height_m,
        extra_note: typed_height_m === null ? "" : DEFAULT_HEIGHT_NOTE,
        material: material ?? "",
        diameter: diameter ?? "",
      });
    }
  }
  return register;
}
