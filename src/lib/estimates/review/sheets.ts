import { sumPlanTraceValues } from "@/lib/takeoff/plan-traces/values";
import { editableRegister, runQuantities, verticalName, verticalRouteIssue, type StoredVerticalRegister } from "@/lib/takeoff/vertical-register";
import type { ItemLineVerticalPart } from "@/lib/takeoff/item-table";
import type { PlanTracesPageView } from "@/lib/takeoff/plan-traces/api-contracts";
import { figure, matches } from "./lines";
import type { Analysis, Card, ReviewQuery } from "./contract";

export type Reading = {
  label: string; itemId: string; sheet: string; key: string; page: number; job?: string;
  quantity: number | null; unit: string; evidence: string;
};
const target = (row: Reading) => ({ poste: row.itemId, plan: row.key, page: row.page, lecture: row.job });

export function routes(rows: Reading[], register: StoredVerticalRegister, filter?: string, links = new Map<string, ItemLineVerticalPart & {label:string}>()): Analysis {
  const cards: Card[] = [];
  const levels = new Map(register.levels.map(l => [l.id, l]));
  for (const v of editableRegister(register).verticals) {
    const name = verticalName(v);
    const issue = verticalRouteIssue(v.runs, levels);
    let previous: string | null = null;
    for (const run of v.runs) {
      const reading = runQuantities(run, levels);
      const ends = [run.bottom, run.top].map(e => {
        const level = levels.get(e.level_id ?? "");
        return level ? level.building + " " + level.level : e.label ?? "?";
      });
      const breakInRoute = previous && previous !== run.bottom.level_id;
      previous = run.top.level_id;
      const title = [name, run.diameter, run.material].filter(Boolean).join(" · ");
      if (!matches(title, filter)) continue;
      cards.push({ titre: title, verticales: true, niveau: issue || breakInRoute || reading.length == null ? "alerte" : "info",
        constat: [ends.join(" → "), reading.length == null ? "Longueur inconnue" : figure(reading.length) + " m",
          breakInRoute && "Jonction entre niveaux à vérifier", issue, ...reading.missing].filter(Boolean).join(" · ") });
    }
  }
  const grouped = Map.groupBy(rows, r => r.itemId);
  for (const id of new Set([...grouped.keys(), ...links.keys()])) {
    const group = grouped.get(id) ?? [];
    const first = group[0];
    const link = links.get(id);
    const label = first?.label ?? link?.label;
    if (!label || !matches(label, filter)) continue;
    const sheets = [...new Set(group.map(row => row.sheet))];
    if (sheets.length > 1 || link) {
      const current = link?.active && link.status === "counted" && link.registerRevision === register.revision &&
        link.stackRevision === register.stack_revision && !link.leftOut;
      const vertical = link && link.active ? [
        current ? "Part verticale retenue · " + figure(link.quantity) + " " + link.unit : "Part verticale partielle ou à revalider",
        ...link.lines.map(l => [l.nature,l.material,l.diameter].filter(Boolean).join(" ")),
      ].join(" · ") : "Aucune liaison verticale active sur ce poste";
      cards.push({ titre: "Parcours à vérifier · " + label, ...(first ? target(first) : {verticales:true}), niveau: "controle",
        constat: [vertical, sheets.length ? sheets.join(" ↔ ") + " · Sens à confirmer sur les coupes." : "Aucun relevé ventilable par feuille."].join("\n") });
    }
    const seen = new Set<string>();
    for (const r of group) {
      const signature = JSON.stringify([r.key, r.page, r.quantity, r.unit, r.evidence]);
      const duplicate = seen.has(signature);
      seen.add(signature);
      cards.push({ ...target(r), titre: r.label, niveau: duplicate || r.quantity == null ? "controle" : "info",
        constat: [r.sheet, r.quantity == null ? "Mesure à confirmer" : figure(r.quantity) + " " + r.unit, r.evidence,
          duplicate && "Occurrence identique, vérifier le doublon"].filter(Boolean).join(" · ") });
    }
  }
  return { cards, notes: ["Par poste et par verticale du registre. Vérifiez les jonctions sur les coupes et les synoptiques. Aucun cumul entre vues."] };
}

/** Compare multisets per item and unit. Never multiply a reference quantity by the number of storeys. */
export function compareSheets(rows: Reading[], filter?: string): Analysis {
  const sheets = [...Map.groupBy(rows, r => JSON.stringify([r.key, r.page])).values()];
  const level = (value: string) => value.replace(/([+-])\s*(?=\d)/g, (_, sign) => sign === "+" ? " plus " : " moins ");
  const choices = filter ? sheets.filter(group => matches(level(group[0].sheet), level(filter))) : sheets.slice(0,1);
  if (choices.length > 1) return { cards: [], notes: ["Plusieurs feuilles témoins possibles. Précisez le nom et la page.", ...choices.slice(0, 5).map(g => g[0].sheet)] };
  const reference = choices[0];
  const cards: Card[] = [];
  if (!reference || sheets.length < 2) return { cards, notes: ["Il faut une feuille témoin identifiable et une seconde feuille avec des relevés."] };
  const group = (lines: Reading[]) => Map.groupBy(lines, r => JSON.stringify([r.itemId, r.unit]));
  const values = (lines: Reading[]) => lines.map(l => l.quantity).sort((a,b) => (a ?? -1) - (b ?? -1));
  const base = new Map(Array.from(group(reference), ([key, lines]) =>
    [key, { item: lines[0], quantities: values(lines) }] as const));
  for (const sheet of sheets) {
    if (sheet === reference) continue;
    const other = group(sheet);
    const all = new Set([...base.keys(), ...other.keys()]);
    const changed: Card[] = [];
    let shared = 0;
    for (const key of all) {
      const before = base.get(key), after = other.get(key) ?? [];
      if (before && after.length) shared++;
      const a = before?.quantities ?? [], b = values(after);
      if (a.length === b.length && a.every((quantity, i) => quantity !== null && quantity === b[i])) continue;
      const item = after[0] ?? before!.item;
      const show = (numbers: (number | null)[]) => numbers.length ? numbers.map(n => n === null ? "?" : figure(n)).join(" + ") + " " + item.unit : "non repéré";
      changed.push({ titre: item.label, niveau: "controle", ...target(item),
        constat: `${reference[0].sheet} · ${show(a)} → ${sheet[0].sheet} · ${show(b)}${after.length ? "" : " (lien vers le témoin)"}` });
    }
    cards.push({ titre: sheet[0].sheet, niveau: changed.length ? "controle" : "info", ...target(sheet[0]),
      constat: `${shared} poste(s) commun(s) sur ${all.size} · ${changed.length} différence(s) ou inconnue(s). ${shared === all.size && !changed.length ? "Reprise envisageable après contrôle des implantations." : "Ne reprenez pas les quantités en bloc."}` }, ...changed);
  }
  return { cards, notes: ["Témoin · " + reference[0].sheet, "Comparaison des observations relevées, sans déduction de quantité pour une absence. Vérifiez les emplacements sur les plans."] };
}

type Point = { x: number; y: number };
function bends(path: Point[]) {
  let count = 0;
  for (let i=1; i+1<path.length; i++) {
    const a=path[i-1], b=path[i], c=path[i+1];
    const ux=b.x-a.x, uy=b.y-a.y, vx=c.x-b.x, vy=c.y-b.y;
    const size = Math.hypot(ux,uy)*Math.hypot(vx,vy);
    if (size && (ux*vx+uy*vy)/size < Math.cos(Math.PI/8)) count++;
  }
  return count;
}

export function detailByPage(page: PlanTracesPageView, labels: Record<string, string>, plan: string, name: string, query: ReviewQuery) {
  const cards: Card[] = [];
  const paths = page.traces.filter(t => t.kind === "length" && labels[t.itemId]);
  for (const [id, traces] of Map.groupBy(paths, t => t.itemId)) {
    if (!matches(labels[id], query.recherche)) continue;
    const valid = traces.filter(t => "metres" in t.value && t.value.metres > 0);
    const parts = valid.map(t => t.points.map(p => ({x:p.x*page.size.width, y:p.y*page.size.height})));
    const joints = new Map<string, number>();
    for (const path of parts) path.forEach((point,i) => {
      const key = Math.round(point.x*10) + "/" + Math.round(point.y*10);
      joints.set(key, (joints.get(key) ?? 0) + (i===0 || i===path.length-1 ? 1 : 2));
    });
    const elbows = parts.reduce((n, path) => n + bends(path), 0);
    const tees = [...joints.values()].filter(n => n === 3).length;
    const lengths = valid.map(t => "metres" in t.value ? t.value.metres : 0);
    const sum = sumPlanTraceValues(traces.map(t => t.value));
    const total = "total" in sum ? sum.total : 0;
    const scale = "total" in sum ? [sum.mixed ? null : sum.provenances.join(", "), sum.note].filter(Boolean).join(" · ") : sum.refused;
    const pipe = /\b(tubes?|tuyaux?|tuyauterie|canalisations?|conduites?|ef|ecs|ep|eu|ev|dn\s*\d+)\b/i.test(labels[id]);
    const bars = query.barre, step = query.entraxe;
    const components = [
      `Tube · ${figure(total)} m`,
      bars && `Barres de ${figure(bars)} m · ${lengths.reduce((n,m) => n + Math.ceil(m/bars - 1e-10), 0)} sans réemploi`,
      `Coudes possibles · ${elbows}`, `Tés possibles · ${tees}`,
      step && `Supports · ${lengths.reduce((n,m) => n + 1 + Math.ceil(m/step - 1e-10), 0)} à ${figure(step)} m maximum`,
      query.calorifuge && `Calorifuge · ${figure(total)} m`,
      query.heuresParUnite != null && `Pose tube · ${figure(total*query.heuresParUnite)} h à ${figure(query.heuresParUnite)} h/m`,
      "Réductions, consommables et pose des accessoires à préciser.",
    ].filter(Boolean);

    cards.push({ titre: labels[id], poste: id, plan, page: page.page, niveau: "controle",
      constat: `${name} · p. ${page.page} · révision ${page.revision} · ${scale}.`,
      ...(valid.length ? { proposition: !pipe ? `Longueur · ${figure(total)} m. Type de réseau à confirmer avant de prévoir des accessoires.` : components.join("\n") } : {}) });
  }
  return cards;
}
