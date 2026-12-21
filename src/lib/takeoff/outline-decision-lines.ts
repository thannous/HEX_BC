import { foldWords } from "@/lib/text/fold";

import type { OutlineLine, OutlineSection } from "./estimate-outline";
import type { OutlineDraft } from "./estimate-outline-draft";
import { sha256Hex } from "./sha256";
import { suggestDecision } from "./outline-decision";

type Answer = NonNullable<OutlineDraft["answers"]>[number];
type Placement = { node: OutlineSection; line: OutlineLine };
const keyOf = (value: string) => sha256Hex(value).slice(0, 24);
const subject = (value: string) => foldWords(value).replace(/\b(?:existant[e]?|neuf|neuve)\b/gu, "").replace(/\s+/gu, " ").trim();

// An exact equipment reference can survive a change of wording between a question
// and a measurement. A diameter, a number or a room name alone is not a reference.
function reference(title: string) {
  const tags = title.toUpperCase().match(/\b[A-Z]{1,6}-[A-Z]?\d{1,5}[A-Z]?\b/gu);
  return tags?.length === 1 && !/^(?:DN|PN|R|NIV)-/u.test(tags[0]) ? tags[0] : null;
}

/** Compose the draft only. A reply is never a measured origin or a validated estimate item. */
export function decisionLines(nodes: Map<string, OutlineSection>, draft: OutlineDraft) {
  type Zones = Set<string | null>;
  const byPage = new Map<string, Map<Placement, Zones>>();
  const postes = new Map<string, Placement>();
  const moves = new Map(draft.moves.map(move => [move.key, move.parent]));
  const pageKey = (document: string, page: number | null) => JSON.stringify([document, page]);
  for (const node of nodes.values()) for (const line of node.lines) {
    const placement = { node, line };
    // A prescribed item keeps its exact identity even after a multipage consolidation.
    if (line.match === line.key) {
      postes.set(line.match, placement);
      continue;
    }
    for (const origin of line.origins) {
      const key = pageKey(origin.document, origin.page);
      const page = byPage.get(key) ?? new Map<Placement, Zones>();
      const zones = page.get(placement) ?? new Set<string | null>();
      zones.add(origin.zone === null ? null : foldWords(origin.zone ?? ""));
      page.set(placement, zones);
      byPage.set(key, page);
    }
  }
  const added = new Map<string, Placement>();
  return (answer: Answer, match: string | undefined, branch: OutlineSection) => {
    const decision = answer.decision ?? suggestDecision(answer.text);
    if (decision === "note" || !answer.work.trim() || answer.work === "Point à préciser") return { node: branch };
    const source = pageKey(keyOf(answer.file ?? answer.job), answer.page);
    const tag = reference(answer.work);
    const zone = foldWords(answer.zone ?? "");
    const key = keyOf(JSON.stringify(["decision", source, tag ?? foldWords(answer.work), zone]));
    const moved = nodes.get(moves.get(key) ?? "");
    const poste = match && postes.get(match);
    if (poste) return { node: poste.node, lineKey: poste.line.key, decision };
    if (postes.size) return { node: branch, conflict: true };
    const candidates: Placement[] = [];
    let uncertain = false;
    for (const [placement, zones] of byPage.get(source) ?? []) {
      const { line } = placement;
      if (zone && !zones.has(zone) && !zones.has("") && !zones.has(null)) continue;
      const sameTag = tag && reference(line.title) === tag;
      const exact = line.match === match || foldWords(line.title) === foldWords(answer.work);
      if ((sameTag || exact) && zones.size === 1 && zones.has(zone)) candidates.push(placement);
      else if (sameTag || exact || subject(line.title) === subject(answer.work)) uncertain = true;
    }
    if (candidates.length > 1 || uncertain) return { node: branch, conflict: true };
    const found = candidates[0] ?? added.get(key);
    if (found) {
      // A late measurement replaces the provisional row. Keep its explicit placement
      // unless the measured line already has one or spans several plans.
      if (moved && found.node !== moved && !found.line.manual && !found.line.overlap) {
        found.node.lines = found.node.lines.filter(line => line !== found.line);
        moved.lines.push(found.line);
        found.line.manual = true;
        found.node = moved;
      }
      return { node: found.node, lineKey: found.line.key, decision };
    }
    const node = moved ?? branch;
    const title = decision === "replace"
      ? "Remplacement · " + answer.work.replace(/\s+existant(?:e|es|s)?\b/giu, "")
      : answer.work;
    const line: OutlineLine = { key, match: key, title, unit: null, origins: [], provisional: true, overlap: false, manual: !!moved };
    node.lines.push(line);
    added.set(key, { node, line });
    return { node, lineKey: key, decision };
  };
}
