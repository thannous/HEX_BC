import { networksNamedAnywhere } from "./vectors/vocabulary";
import { extractTakeoffLevelZoneCandidates, leadingTakeoffLevel, TAKEOFF_LEVEL_PATTERNS, takeoffLevelRank } from "./page-triage";
import { surfaceInside, type BandOutline } from "./shared-bands/geometry";
import type { TakeoffPlanArea } from "./plan-areas";
import { drawingPurpose } from "./drawing-view";
import { scopeInstructionPassage, scopePassage } from "./plan-reading-passages";
import type { TakeoffPreparation, TakeoffPreparationSource } from "./preparation";

export const DEFAULT_DOSSIER_SCOPE_INCLUSION = "Toutes les pages et tous les ouvrages des plans retenus";

function needsOutline(plan: TakeoffPreparationSource, page: number) {
  const view = drawingPurpose(plan, page);
  return view !== "synoptique" && view !== "coupe" && view !== "detail";
}

export function outlineTarget(plan: TakeoffPreparationSource, areas: readonly TakeoffPlanArea[]) {
  const count = plan.sealed_page_count ?? plan.page_count ?? 1;
  const pages = plan.pages.length ? plan.pages : Array.from({ length: Math.min(count, 2000) }, (_, index) => index + 1);
  const included = new Set(areas.filter(area => area.mode === "include" && area.document_id === plan.document_id)
    .map(area => area.page));
  let measuring = false;
  for (const page of pages) {
    if (!needsOutline(plan, page)) continue;
    if (!included.has(page)) return { measuring: true, page };
    measuring = true;
  }
  return { measuring, page: null };
}

const normalize = (label: string) => label.toLocaleLowerCase("fr").normalize("NFD").replace(/\p{M}/gu, "")
  .replace(/−/g, "-").replace(/[^\p{L}\d+-]+/gu, " ").trim();

// Compare explicit trade identifiers, including aliases. Free prose is still part of the recap the user confirms.
function scopeIdentifiers(text: string) {
  const { levels, zones } = extractTakeoffLevelZoneCandidates(text);
  return {
    levels: levels.map(level => level === "R+0" ? "RDC" : level.replace(/^R-/, "SS")),
    zones, networks: networksNamedAnywhere(text).flatMap(code => code === "EUV" ? ["EU", "EV"] : [code]),
  };
}

// Only an exclusion naming the whole level or zone rules it out. "Tubes au SS2" excludes no other SS2 item.
function exclusionKey(value: string) {
  const clean = normalize(value);
  if (/^(?:niveau )?(?:r\s*[+-]\s*\d{1,2}|ss\s*-?\s*\d{1,2}|sous[ -]sol \d{1,2}|rdc|rez[ -]de[ -]chaussee)$/.test(clean)) {
    return scopeIdentifiers(clean).levels[0] ?? clean;
  }
  if (/^z(?:one)?\s*-?\s*\d{1,2}$/.test(clean)) return scopeIdentifiers(clean).zones[0] ?? clean;
  return clean;
}

// "Du RDC au R+3" includes R+1 and R+2. Expand only adjacent, explicit endpoints, never a list of floors.
function includeLevelRanges(text: string, levels: string[]) {
  const rank = (level: string) => takeoffLevelRank(level.replace(/^SS/, "R-"));
  const allowed = new Set(levels);
  for (const [pattern, format] of TAKEOFF_LEVEL_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const after = text.slice(match.index + match[0].length);
      const separator = /^\s*(?:(?:au|[àa])(?=\s)|[-–—])\s*/iu.exec(after);
      if (!separator) continue;
      const end = leadingTakeoffLevel(after.slice(separator[0].length));
      if (!end) continue;
      const from = rank(format(match)), to = rank(end.value);
      if (from === null || to === null) continue;
      for (let n = Math.min(from, to) + 1; n < Math.max(from, to); n++) {
        allowed.add(n === 0 ? "RDC" : n < 0 ? "SS" + -n : "R+" + n);
      }
    }
  }
  return [...allowed];
}

function identifierConflict(text: string, scope: TakeoffPreparation["scope"], labels: string[]) {
  // A negative clause or a range does not give a closed list of inclusions.
  if (/\b(?:hors|sauf|sans|pas|exclure|exclus?|exclues?|entre|jusqu|a partir)\b|\d\s*(?:a|-)\s*(?:z\s*)?\d/.test(normalize(text))) return null;
  const target = scopeIdentifiers(text);
  if (target.levels.length > 1) target.levels = includeLevelRanges(text, target.levels);
  const names = { levels: "Le niveau", zones: "La zone", networks: "Le réseau" };
  const named = scopeIdentifiers([...scope.inclusions.filter(value => value !== DEFAULT_DOSSIER_SCOPE_INCLUSION), ...labels].join(" ; "));
  for (const key of ["levels", "zones", "networks"] as const) {
    const required = new Set<string>(target[key]);
    if (!required.size) continue;
    const selected = [...scope[key].flatMap(value => scopeIdentifiers(value)[key]), ...named[key]];
    const unexpected = selected.find(value => !required.has(value));
    if (unexpected) {
      return names[key] + " « " + unexpected +
        " » contredit la consigne du brief (« " + [...required].join(", ") + " »). Vérifiez les filtres et les zones à chiffrer.";
    }
  }
  return null;
}

function isRestriction(value: string) {
  const label = normalize(value);
  return label && value !== DEFAULT_DOSSIER_SCOPE_INCLUSION && scopePassage(value)
    && !/^(?:tou[ts]|toutes?)(?: les?| la)?(?: plans?| dossier| ouvrages?| zones?| pages?| reseaux?| lots?| niveaux?| batiments?| mesurer)?$/.test(label);
}

/**
 * For non-convex or numerous exclusions, the outer boundary alone cannot prove full coverage.
 * Every positive-area remainder has a nonvertical edge with the remainder just above it (increasing y).
 * Sweep along each such supporting line, counting crossings on that side only. This also finds enclosed
 * islands, without raster sampling or enumerating subsets of the exclusions.
 */
function hasMeasurableInterior(surface: BandOutline, exclusions: BandOutline[]) {
  const edges = [surface, ...exclusions].flatMap((ring, id) =>
    ring.map((a, i) => ({ a, b: ring[(i + 1) % ring.length], id })));
  const tolerance = 1e-12;
  for (const { a, b } of edges) {
    if (a.x === b.x) continue;
    const length = Math.hypot(b.x - a.x, b.y - a.y) * Math.sign(b.x - a.x);
    const dx = (b.x - a.x) / length, dy = (b.y - a.y) / length;
    const height = (p: BandOutline[number]) => (p.y - a.y) * dx - (p.x - a.x) * dy;
    const crossings: { position: number; id: number }[] = [];
    for (const { a: p, b: q, id } of edges) {
      const hp = height(p), hq = height(q);
      // The half-open rule selects the side immediately above a coincident edge, even at shared vertices.
      if ((hp > tolerance) === (hq > tolerance)) continue;
      const t = Math.abs(hp) <= tolerance ? 0 : Math.abs(hq) <= tolerance ? 1 : hp / (hp - hq);
      crossings.push({ position: (p.x + t * (q.x - p.x)) * dx + (p.y + t * (q.y - p.y)) * dy, id });
    }
    crossings.sort((left, right) => left.position - right.position);
    const inside = new Set<number>();
    let last = -Infinity;
    for (const { position, id } of crossings) {
      if (position - last > tolerance && inside.size === 1 && inside.has(0)) return true;
      if (!inside.delete(id)) inside.add(id);
      last = position;
    }
  }
  return false;
}

/** A free-text rule never authorizes measuring the entire dossier. Check the actual selection again after sealing. */
export function scopeConflict({ scope, sources }: TakeoffPreparation, dispatchedUnit = false) {
  const rule = scope.instruction;
  if (!rule) return null;
  if (!scopeInstructionPassage(rule.text)) return "Reformulez la consigne du brief sans prix ni quantité pour la transmettre au métré.";
  const filters = [...scope.buildings ?? [], ...scope.lots, ...scope.networks, ...scope.levels, ...scope.zones, ...scope.inclusions];
  const excluded = new Set(scope.exclusions.map(exclusionKey));
  const included = scope.plan_areas?.filter(area => area.mode === "include" && sources.some(source => source.active
    && source.document_id === area.document_id && (!source.pages.length || source.pages.includes(area.page)))) ?? [];
  const mismatch = identifierConflict(rule.text, scope, included.map(area => area.label));
  if (mismatch) return mismatch;
  const subject = normalize(rule.text).replace(/^(?:uniquement|seulement) | (?:uniquement|seulement)$/g, "");
  const clash = [...filters, ...included.map(area => area.label), subject].find(label => excluded.has(exclusionKey(label)));
  if (clash) return "Le périmètre inclut et exclut « " + clash + " ». Corrigez les filtres avant de lancer le métré.";
  for (const area of included) {
    const holes = scope.plan_areas?.filter(other => other.mode === "exclude" && area.page === other.page
      && area.document_id === other.document_id && area.source_sha256 === other.source_sha256) ?? [];
    if (!holes.length) continue;
    const outlines = holes.map(hole => hole.outline);
    const size = { width: 1, height: 1 };
    const coverage = surfaceInside(area.outline, outlines, size);
    if (coverage.exact ? coverage.inside >= coverage.total - 1e-10 : !hasMeasurableInterior(area.outline, outlines)) {
      return "La zone à chiffrer « " + area.label + " » est entièrement exclue. Vérifiez les contours du plan.";
    }
  }
  if (rule.mode === "filters") {
    return filters.some(isRestriction) ? null
      : "La consigne du brief restreint le métré. Précisez un lot, un réseau, une zone ou les éléments à relever.";
  }

  let bounded = false;
  for (const plan of sources) {
    if (plan.kind !== "plan" || !plan.active) continue;
    const count = plan.sealed_page_count ?? plan.page_count ?? 1;
    if (!plan.pages.length && count > 2000) return "Sélectionnez les pages à mesurer avant de délimiter le périmètre.";
    const { page, measuring } = outlineTarget(plan, included);
    if (page) {
      return { documentId: plan.document_id, page,
        message: "La consigne du brief limite le métré. Délimitez la zone à chiffrer sur « " + plan.document_name +
          " » (p. " + page + ") ou retirez cette page dans Mes documents." };
    }
    bounded ||= measuring;
  }
  // A sealed launch may be dispatched one PDF at a time, including a supporting view on its own.
  return bounded || dispatchedUnit ? null : "Retenez un plan d’implantation et délimitez la zone à chiffrer. Les vues complémentaires seules ne suffisent pas.";
}
