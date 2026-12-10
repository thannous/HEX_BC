import {
  editableRegister,
  registerQuantities,
  shaftName,
  verticalName,
  type StoredVerticalRegister,
} from "../vertical-register";
import { pointsToMetres } from "../vectors/geometry";
import { fromFrame, onPage } from "./frame";
import { calageOf, pageKey, referenceOf, sheetSize, type Level, type Mark, type Plan, type Reperage } from "./model";

export class VerticalExportError extends Error {}

export type ExportTitle = { project: string; building: string; date: string };
export const buildingLabel = (building: string) => building || "Bâtiment principal";

function markState(mark?: Mark) {
  return !mark ? "Non repérée" : mark.replace ? "À replacer" : mark.review ? "À revoir" : "Repérée";
}

export function sheetMarks(data: Reperage, level: Level, plan: Plan) {
  const frame = referenceOf(data, level.building);
  const calage = calageOf(data, level, plan);
  return data.marks.flatMap((mark) => {
    if (mark.level_id !== level.id || mark.replace || mark.frame_id !== frame?.id) return [];
    const vertical = data.verticals.find((v) => v.id === mark.vertical_id);
    const witness = mark.placed_on;
    const point =
      calage?.status === "validated"
        ? fromFrame(mark, sheetSize(calage), calage)
        : witness && pageKey(witness) === pageKey(plan)
          ? witness.point
          : undefined;
    return vertical && point && onPage(point) ? [{ ...point, name: vertical.name, shaft: vertical.shaft }] : [];
  });
}

/** Join the two existing readers only when both generations agree. Every measured value belongs to the rubric. */
export function buildVerticalExport(data: Reperage, stored: StoredVerticalRegister, building: string) {
  if (data.stack_revision !== stored.stack_revision || data.register_revision !== stored.revision)
    throw new VerticalExportError("Les niveaux ou la rubrique ont changé. Rechargez la page avant d’exporter.");
  const levels = stored.levels.filter((l) => l.building === building).sort((a, b) => a.rank - b.rank);
  if (!levels.length) throw new VerticalExportError("Ce bâtiment ne contient aucun niveau à exporter.");
  const byId = new Map(stored.levels.map((l) => [l.id, l]));
  const frame = referenceOf(data, building);
  const denominator = frame?.frame_denominator;
  const register = editableRegister(stored);
  const quantities = registerQuantities(register, stored.levels);
  const singleBuilding = stored.levels.every((l) => l.building === building);
  const verticals = register.verticals.flatMap((v) => {
    const routeBuildings = data.verticals.find((vertical) => vertical.id === v.id)?.buildings ?? [];
    const marks = new Map(data.marks.filter((m) => m.vertical_id === v.id).map((m) => [m.level_id, m]));
    const marked = levels.filter((l) => marks.has(l.id));
    if (!routeBuildings.includes(building) && !marked.length && !(singleBuilding && !routeBuildings.length)) return [];
    const q = quantities.verticals.get(v.key)!;
    const runs = v.runs.map((r, i) => {
      const bottom = byId.get(r.bottom.level_id ?? ""),
        top = byId.get(r.top.level_id ?? "");
      // A run without an end here belongs to another building's quantities, e.g. after a vertical moved away from its old marks.
      const ends = [bottom, top].filter((l) => l !== undefined);
      if (ends.length && ends.every((l) => l.building !== building)) return null;
      const crossed =
        q.route || bottom?.building !== building || top?.building !== building
          ? []
          : levels.filter((l) => l.rank >= bottom.rank && l.rank <= top.rank);
      const offsets: { lower: string; upper: string }[] = [];
      let previous: Mark | undefined;
      for (const l of crossed) {
        const mark = marks.get(l.id);
        if (!mark) continue;
        if (mark.replace || mark.review || mark.frame_id !== frame?.id) {
          previous = undefined;
          continue;
        }
        if (
          previous &&
          denominator &&
          pointsToMetres(Math.hypot(mark.x - previous.x, mark.y - previous.y), denominator) > 0.5
        )
          offsets.push({ lower: previous.level_id, upper: mark.level_id });
        previous = mark;
      }
      const measured = q.runs[i];
      return {
        bottom: bottom?.level ?? r.bottom.label,
        top: top?.level ?? r.top.label,
        crossed,
        crossesTop: r.crosses_top_slab,
        offsets,
        material: r.material,
        diameter: r.diameter,
        extra: r.extra_length_m,
        extraNote: r.extra_note,
        height: q.route ? null : (measured.height?.value ?? null),
        length: q.route ? null : measured.length,
        slabs: q.route ? null : measured.slabs,
        issue: q.route ?? measured.missing.join(", "),
      };
    }).filter((run) => run !== null);
    return [
      {
        name: verticalName(v),
        shaft: v.shaft,
        group: v.shaft === null ? "Hors gaine" : shaftName(v.shaft),
        nature: v.nature,
        note: v.note,
        marked,
        marks,
        runs,
      },
    ];
  });
  const sheets = data.levels
    .filter((l) => l.building === building)
    .sort((a, b) => a.rank - b.rank)
    .map((level) => ({
      level,
      plans: level.plans.map((plan) => ({
        plan,
        calage: calageOf(data, level, plan),
        marks: sheetMarks(data, level, plan),
      })),
      rows: verticals.flatMap((v) => {
        const runs = v.runs.filter((r) => r.crossed.some((l) => l.id === level.id));
        const mark = v.marks.get(level.id);
        if (!mark && !runs.length) return [];
        const crossed = new Set(runs.flatMap((r) => r.crossed.map((l) => l.id)));
        const pairs = new Map(runs.map((r) => [JSON.stringify([r.material, r.diameter]), r]));
        const transitions = [...pairs.values()];
        return [
          {
            name: v.name,
            group: v.group,
            nature: v.nature,
            material: transitions.map((r) => r.material || "—").join(" / ") || "—",
            diameter: transitions.map((r) => r.diameter || "—").join(" / ") || "—",
            levels:
              levels
                .filter((l) => crossed.has(l.id))
                .map((l) => l.level)
                .join(", ") || "Hors tracé",
            state: markState(mark),
          },
        ];
      }),
    }));
  return { levels, verticals, sheets, denominator };
}

export type VerticalExport = ReturnType<typeof buildVerticalExport>;
export type ExportRun = VerticalExport["verticals"][number]["runs"][number];
