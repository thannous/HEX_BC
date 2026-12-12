import type { PdfRenderedPage } from "@/lib/pdf/page-render-server";
import { detectDrawingKind } from "../takeoff/drawing-view";
import { hasCommercialQuoteCover } from "./intake-commercial-quote";
import type { IntakeCoverHint } from "./intake";

type FirstPage = Pick<PdfRenderedPage, "text" | "textTruncated" | "regionText" | "alternateRegionText" | "failed">;

const normalize = (line: string) => line.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[’']/g, " ").replace(/\s+/g, " ").trim();

// Only stand-alone titles or a title followed by a subtitle. A reference such as
// « suivant CCTP » or « DPGF à compléter » is not the nature of the document.
const headings: [IntakeCoverHint, RegExp][] = [
  ["cctp", /^(?:c\.?c\.?t\.?p\.?|cahier des clauses techniques particulieres)(?:$| *[:–—-]| lot\b)/],
  ["dpgf", /^(?:d\.?p\.?g\.?f\.?|decomposition du prix global et forfaitaire)(?:$| *[:–—-]| lot\b)/],
  ["bpu_dqe", /^(?:b\.?p\.?u\.?|d\.?q\.?e\.?|bordereau des prix unitaires|(?:detail|devis) quantitatif estimatif)(?:$| *[:–—-]| lot\b)/],
  ["nomenclature", /^nomenclature (?:des |du )?(?:equipements|appareils|portes|menuiseries|materiels?|ouvrages)(?:$| *[:–—-])/],
  ["plans", /^(?:plan |vue en plan|synoptique\b|schema |coupe )/],
];

// PDF.js can mark the line break on an empty item. The spatial excerpt skips such
// items. Restore only breaks from a unique, complete sequence of lines on this page.
function coverLines(page: string, region: string) {
  const local = region.split(/[\n\r]+/).map(normalize).filter(Boolean);
  if (!local.length) return [];
  const excerpt = local.join(" ");
  const flat = page.replaceAll("\n", " ");
  const start = flat.indexOf(excerpt);
  const end = start + excerpt.length;
  if (start < 0 || flat.lastIndexOf(excerpt) !== start ||
      (start && page[start - 1] !== "\n") || (end < page.length && page[end] !== "\n")) return local;
  return page.slice(start, end).split("\n");
}

/** Use the two excerpts already read for the cartouche. Store a bounded hint, never a copy of the page. */
export function readIntakeCover(first: FirstPage, pageCount: number | null, numberedDrawing: boolean): IntakeCoverHint | undefined {
  if (first.failed || first.textTruncated || !first.text.trim()) return;
  if (hasCommercialQuoteCover(first.text)) return "commercial_quote";
  const upper = first.alternateRegionText ?? "";
  const drawing = numberedDrawing ? first.regionText ?? "" : "";
  const page = first.text.split(/[\n\r]+/).map(normalize).filter(Boolean).join("\n");
  const lines = [...coverLines(page, upper), ...coverLines(page, drawing)];
  if (/\b(?:sommaire|liste des pieces|pieces (?:a fournir|constitutives)|reglement de (?:la )?consultation|demande de (?:prix|devis)|offre commerciale|proposition commerciale)\b/.test(lines.join(" "))) return;
  const found = new Set<IntakeCoverHint>();
  for (const line of lines) {
    if (line.length > 130) continue;
    // « CCTP-DPGF » contains competing titles, « BPU / DQE » names one category.
    // Only a heading can introduce a list, never a body reference such as « Voir : CCTP ».
    const parts = line.split(/[-‐‑‒–—―:：/|,;+&·•]+|\bet\b(?! forfaitaire\b)/).map(part => part.trim());
    for (const [index, part] of parts.entries()) {
      const match = headings.find(([kind, pattern]) => pattern.test(part) && (kind !== "plans" || detectDrawingKind(part)));
      if (match) found.add(match[0]);
      else if (index === 0) break;
    }
  }
  if (found.size !== 1) return;
  const [kind] = found;
  const content = page.replaceAll("\n", " ");
  const scale = /\bechelle\s*:?\s*1\s*[/:]\s*\d+/.test(content);
  if (kind === "plans") return pageCount === 1 && (numberedDrawing || scale) ? kind : undefined;
  if (numberedDrawing || scale) return;
  if (kind === "nomenclature" && (!/\b(?:repere|designation)\b/.test(content) || !/\b(?:quantite|qte)\b/.test(content)
    || /\b(?:prix|montant|pu ht)\b/.test(content))) return;
  return kind;
}
