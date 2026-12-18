import { briefLotKeyFor, briefLotLabels } from "@/lib/affaires/brief-lots";
import type { AffaireIntakeBriefDraft, AffaireIntakeBriefSource } from "@/lib/affaires/intake";
import { extractTakeoffLevelZoneCandidates, leadingTakeoffLevel } from "@/lib/takeoff/page-triage";

type Source = AffaireIntakeBriefSource;
type Location = { label: string; rooms: Set<string>; sources: Source[] };
export type ScopeDetails = Map<string, { text: string; source: Source }[]>;

// Only shorten a bare level/zone or an older explanation of a file's title.
// A qualifier, a range, an exception or an uncertain reading needs its full text.
const noLocation = /sans (?:indiquer|préciser|mentionner) (?:de )?(?:niveau|zone) ni (?:de )?(?:zone|niveau)[. ]*$/iu;
const restriction = /\b(?:hors|sauf|sans|pas|ni|non|aucun\w*|excl\w*|uniquement|seul\w*|limit\w*|mais|ou|exception)\b/iu;
const uncertainty = /\b(?:possible|reserve|contradic\w*|ecart|incoher\w*|incertain\w*|doute|potentiel\w*)\b|a (?:verifier|confirmer|preciser)|\?/iu;
// Never collapse two buildings, named areas or an interval to a shared numeric code.
const otherPlaces = /\b(?:bat|batiments?|aile|secteur|zones|niveaux)\b|\bzone\s+(?!z?\d{1,2}\b)[a-z]|\d\s*(?:a|et|[-–])\s*\d/iu;

function documentaryLocation(text: string) {
  const match = /^Lot\s+(.+?)\s+[—–-]\s+([^:]+?)\s*:\s*(.+)$/iu.exec(text);
  if (!match) {
    const level = leadingTakeoffLevel(text);
    const rest = text.slice(level?.length ?? 0).replace(/^[\s,·–]+/u, "");
    if (rest && !/^(?:zone\s*)?Z?\d{1,2}\.?$/iu.test(rest)) return null;
    const zone = extractTakeoffLevelZoneCandidates(rest).zones[0];
    if ((!level && !zone) || (rest && !zone)) return null;
    return { lot: null, room: null, label: [level?.value, zone && "Zone " + zone].filter(Boolean).join(" · ") };
  }

  const [, lot, subject, evidence] = match;
  if (!/intitulé|métadonnées|nom du fichier|cartouche/iu.test(evidence)) return null;
  const statement = text.replace(noLocation, "").normalize("NFD").replace(/\p{M}/gu, "");
  if (restriction.test(statement) || uncertainty.test(statement) || otherPlaces.test(statement)) return null;
  const { levels, zones } = extractTakeoffLevelZoneCandidates(subject + " " + evidence);
  if (levels.length > 1 || zones.length > 1) return null;
  if (noLocation.test(text) && (levels.length || zones.length)) return null;
  const room = /^(?:local|salle|atelier|hall|chaufferie|toiture|terrasse|parking)\b/iu.test(subject) ? subject : null;
  const label = [levels[0], zones[0] && "Zone " + zones[0]].filter(Boolean).join(" · ");
  if (!label && !room && !noLocation.test(text)) return null;
  return { lot, room, label };
}

/** A read-only view. Keep the original indexes for editing and for every deep link. */
export function briefScopeDisplay(draft: AffaireIntakeBriefDraft, lookup: Map<string, Source[]>) {
  const inventory = new Set(draft.sources.filter(s => s.blockKey === "received_pieces").map(s => s.sourceDocumentId));
  const lots = briefLotLabels(draft.lots);
  const lotKey = briefLotKeyFor(lots);
  const details: ScopeDetails = new Map();
  const locations = new Map<string, Location>();
  const remaining: number[] = [];
  draft.scope.forEach((text, index) => {
    const sources = lookup.get("scope:" + index);
    const place = documentaryLocation(text);
    if (!place || !sources?.length || (!place.lot && lots.length > 1) ||
        sources.some(source => !inventory.has(source.sourceDocumentId))) {
      remaining.push(index);
      return;
    }
    // The short form is already fully visible and linked beside its location.
    if (place.lot) {
      for (const source of sources) {
        const entries = details.get(source.sourceDocumentId) ?? [];
        entries.push({ text, source });
        details.set(source.sourceDocumentId, entries);
      }
    }
    if (!place.room && !place.label) return;
    const lot = lotKey(place.lot ?? lots[0] ?? "");
    const showLot = place.lot && (lots.length !== 1 || lotKey(lots[0]) !== lot);
    const prefix = showLot ? "Lot " + place.lot + " · " : "";
    const key = JSON.stringify([lot, place.label || place.room]);
    const location: Location = locations.get(key) ?? {
      label: prefix + (place.label || place.room), rooms: new Set(), sources: [],
    };
    if (place.room && place.label) location.rooms.add(place.room);
    location.sources.push(...sources);
    locations.set(key, location);
  });
  return { remaining, locations: [...locations.values()], details };
}
