import { readFoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import { ESTIMATE_LINE_NATURE_LABELS, resolveEstimateLineNature } from "@/lib/estimates/line-nature";
import { consultationMaterial } from "@/lib/estimates/price-proposal-consultation";
import { normalizeDimensionText, singleDnArticle } from "@/lib/estimates/price-reuse-matching";
import { stripAccents } from "@/lib/text/fold";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import type { Item, Line } from "./lines";

export type Point = { dn: number; line: Line; cents: number; unit: string; family: string; scope: string };

// Normalise notation only for the progression check. Ø, thicknesses, grades, PN and secondary sizes stay in the key.
function notation(value: string) {
  // Keep the case of thread markers until singleDnArticle has bound each port (M versus m).
  return stripAccents(value)
    .replace(/\bdiametre\s+nominal\b/gi, "dn")
    .replace(/\bdn\s*[:=–-]?\s*(\d+(?:[.,]\d+)?)(?:\s*mm\b)?/gi, "dn $1")
    .replace(/\bpe[ -]+hd\b/gi, "pehd")
    .replace(/\bcu\b/gi, "cuivre")
    .replace(/\b(?:acier\s+)?inoxydable\b|\bacier inox\b/gi, "inox")
    .replace(/\b(?:acier\s+)?galva(?:nise)?\b/gi, "acier galvanise")
    .replace(/\b(?:fonte\s+)?smu\b/gi, "fonte smu")
    .replace(/\s+/g, " ").trim();
}

const dnPattern = /\bdn (\d+(?:[.,]\d+)?)/g;
const unsafe = /\bdn \d+(?:\.\d+)?\s*(?:[x/–—-]|a|au|jusqu[\s’']+a)\s*\d|\b(?:entree|sortie|amont|aval|vers|contre|depuis|remplac\w*)\b|[→←]/;
const attributes = new Set(["mm", "ml", "m", "smu", "pn", "l", "aisi", "classe", "type"]);

function pipeHeading(heading: string) {
  if (!/^(?:tubes?|conduites?|canalisations?|tuyaux?|tuyauteries?)\s/i.test(heading) ||
      /\b(?:et|ou|avec|accessoires?|raccords?|dn)\b|[/+,;&Ø–—]|\s-|-\s/i.test(heading)) return false;
  const materials = heading.replace(/\bacier galvanise\b/gi, "galva").split(/[^a-z]+/i).map(consultationMaterial);
  return new Set(materials.filter(Boolean)).size === 1;
}

/** A repeated scalar DN in the description can restate the title. Never strip a second port or a range. */
export function pricePoint(item: Item, line: Line): Point | string | null {
  const title = notation(item.title), detail = notation(item.description ?? "");
  const a = [...title.matchAll(dnPattern)], b = [...detail.matchAll(dnPattern)];
  if (!a.length && !b.length) return null;
  if (!line.priced || !line.pu || line.pu < 0) return "prix absent ou nul";
  const unit = normalizeMeasurementUnit(item.unit_code).unitCode;
  if (!unit) return "unité absente ou inconnue";
  if (a.length > 1 || b.length > 1 || (a.length && b.length && a[0][1] !== b[0][1]) ||
      unsafe.test(normalizeDimensionText(title)) || unsafe.test(normalizeDimensionText(detail)))
    return "diamètres multiples ou sens de raccordement ambigu";
  const remainder = a.length ? detail.replace(dnPattern, " ").trim() : detail;
  // A DPGF can put the pipe family in the heading and only the DN on each row.
  // Use that evidence solely for siblings in a single, explicit pipe section.
  const heading = /^dn \d+(?:[.,]\d+)?$/.test(title) && !remainder && item.parent_id && line.section
    ? notation(line.section) : "";
  const inherited = pipeHeading(heading);
  const text = [inherited && heading, title, remainder].filter(Boolean).join(" ");
  const part = singleDnArticle(text);
  if (!part) return "diamètre ou raccordement ambigu";
  const material = consultationMaterial(text);
  if (!material) return "matière non identifiée";
  if (!part.words.some(w => /[a-z]/.test(w) && !consultationMaterial(w) && !attributes.has(w)))
    return "prestation non identifiée";
  const nature = resolveEstimateLineNature(item);
  const origin = readFoPriceOrigin(item.fo_price_origin);
  // Retain order in detailed installation instructions, even if they repeat the nominal size.
  const conditions = normalizeDimensionText(detail.replace(dnPattern, " ")).replace(/\s+/g, " ").trim();
  const qualifiers = normalizeDimensionText(title.replace(dnPattern, " ")).replace(/\bpn\s*-?\s*\d+(?:\.\d+)?\b/g, "");
  const ordered = /\d|\b(?:avec|sans|hors|compris|inclus|non|sauf|classe|type)\b/.test(qualifiers)
    ? qualifiers.match(/[a-z]+|\d+(?:\.\d+)?/g) : null;
  const family = JSON.stringify([part.key, material, inherited ? item.parent_id : null, conditions, ordered, unit, nature, item.supply_type_id,
    line.imposed, line.split, item.labor_role_id, item.labor_role_atelier_id, item.labor_role_chantier_id,
    item.h_mo_majoration, origin?.transport_mode, origin?.kind === "site" ? origin.site : null]);
  const transport = origin?.transport_mode === "included" ? "transport inclus" :
    origin?.transport_mode === "excluded" ? "hors transport" : "";
  return { dn: part.dn, line, cents: line.pu, unit: unit === "ml" ? "m" : unit, family,
    scope: [ESTIMATE_LINE_NATURE_LABELS[nature], inherited ? "Rubrique " + line.section : material,
      transport, line.imposed && "PU imposé"].filter(Boolean).join(" · ") };
}
