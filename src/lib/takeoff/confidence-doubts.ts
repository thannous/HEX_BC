// The doubts of a measured line (TI-749): what a reading saw that, on the judged keys, came with an error. A line is at
// high confidence only when none of the doubts its rule version retains applies to it; the others are computed,
// recorded and counted by the bench, and never change its level. The reader computes them (vectors/doubts.ts) and the
// worker records them on the line (`metadata.confidence`); this module names them and reads them back. No server code.
//
// Version 1: a doubt is retained once it was seen at least once with an error on a key judged on the drawing or on
// the generator. The list below is that data, kept in this one place.
// Version 2: retain a size leader at an unjoined crossing for targeted review (TI-766).
// Version 3: retain a length whose branches inherit, at a tee, the DN of the pipe they leave (TI-788): on a development
// plan, a key measured on the drawing carries it and is out of tolerance.
// CLASS_FROM_RULE (TI-704, 4/12/2026) is computed and not retained: no key judged on the drawing or on the generator
// carries it (on the development plans the keys that do are judged on the devis, and each of their lines already has
// a retained doubt). The retained set is unchanged, and so is the version.
// CLASS_FROM_MEMBER (TI-662, 10/12/2026) is computed and not retained: a member said the network of the pen on this plan
// page (« Couleur du réseau »), and the line shows it; the retained set is unchanged, and so is the version.
// Version 4 (air ducts, lot 1): retain AIR_DUCT_EVIDENCE on every air duct's length, which is evidence only and never at
// high confidence, and AIR_DUCT_WIDTH_MISMATCH, a duct drawn at another width than the section its labels print.

export const CONFIDENCE_RULE_VERSION = 4;

/** Every doubt the reader computes, in the order a line records them. */
export const CONFIDENCE_DOUBT_CODES = [
  "DN_NOT_READ",
  "MATERIAL_NOT_READ",
  "NETWORK_PARTLY_UNSIZED",
  "LENGTH_IN_FRAGMENTS",
  "PARALLEL_TWIN_RUNS",
  "SHARED_COLOUR_UNRESOLVED",
  "SCALE_NOT_CHECKED",
  "DN_FROM_NEIGHBOUR_ONLY",
  "DN_INHERITED_AT_BRANCH",
  "DASHED_STROKE",
  "LABEL_CONFLICT",
  "LABEL_CROSSING_AMBIGUOUS",
  "CLASS_FROM_MODEL",
  "CLASS_FROM_RULE",
  "CLASS_FROM_MEMBER",
  "AIR_DUCT_EVIDENCE",
  "AIR_DUCT_WIDTH_MISMATCH",
] as const;
export type ConfidenceDoubtCode = (typeof CONFIDENCE_DOUBT_CODES)[number];

/** The doubts that take a line out of high confidence. */
export const RETAINED_DOUBTS: readonly ConfidenceDoubtCode[] = [
  "DN_NOT_READ", "MATERIAL_NOT_READ", "NETWORK_PARTLY_UNSIZED", "LENGTH_IN_FRAGMENTS", "PARALLEL_TWIN_RUNS", "SHARED_COLOUR_UNRESOLVED",
  "LABEL_CROSSING_AMBIGUOUS", "DN_INHERITED_AT_BRANCH", "AIR_DUCT_EVIDENCE", "AIR_DUCT_WIDTH_MISMATCH",
];

/** A vector line written before the rule: the reader never writes it, it is read from a line without `metadata.confidence`. */
export const RULE_NOT_APPLIED = "RULE_NOT_APPLIED";
export type ConfidenceReasonCode = ConfidenceDoubtCode | typeof RULE_NOT_APPLIED;

/** What the user reads for each doubt: one sentence, never a share, never a word the review takes for « faible ». */
export const CONFIDENCE_DOUBT_LABELS: Record<ConfidenceReasonCode, string> = {
  DN_NOT_READ: "Diamètre non lu sur le plan.",
  MATERIAL_NOT_READ: "Matériau non lu sur le plan.",
  NETWORK_PARTLY_UNSIZED: "Une partie de ce réseau reste sans diamètre sur la page : cette longueur peut être incomplète.",
  LENGTH_IN_FRAGMENTS: "Longueur faite surtout de très courts tronçons : le tracé est peut-être en tirets ou lu par morceaux.",
  PARALLEL_TWIN_RUNS: "Des tronçons parallèles très proches sont comptés chacun : la conduite est peut-être comptée deux fois.",
  SHARED_COLOUR_UNRESOLVED: "Des tracés d’une couleur partagée avec ce réseau ne sont pas attribués : cette longueur peut être incomplète.",
  SCALE_NOT_CHECKED: "Échelle non contrôlée par une cote.",
  DN_FROM_NEIGHBOUR_ONLY: "Diamètre repris d’un tronçon voisin, sans libellé sur cette conduite.",
  DN_INHERITED_AT_BRANCH: "Des dérivations sans libellé reprennent le diamètre de la conduite qu’elles quittent : vérifiez leur diamètre.",
  DASHED_STROKE: "Tracé en tirets.",
  LABEL_CONFLICT: "Des libellés se contredisent sur ce réseau.",
  LABEL_CROSSING_AMBIGUOUS: "Une flèche de diamètre aboutit au croisement de deux conduites. Vérifiez le tronçon qu’elle désigne.",
  CLASS_FROM_MODEL: "Réseau classé par un modèle.",
  CLASS_FROM_RULE: "Réseau classé par une règle de dessin : même couleur qu’un réseau reconnu, ou tracé le long de lui.",
  CLASS_FROM_MEMBER: "Couleur du réseau associée par un membre sur cette page du plan.",
  AIR_DUCT_EVIDENCE: "Gaine d’air mesurée à l’axe, en preuve seulement : cette longueur ne rejoint ni les postes ni le devis.",
  AIR_DUCT_WIDTH_MISMATCH: "La gaine est dessinée à une autre largeur que la section lue : vérifiez la section, son unité ou l’échelle.",
  RULE_NOT_APPLIED: "Lecture antérieure à la règle de confiance : relisez le plan pour établir son niveau.",
};

const KNOWN = new Set<string>(CONFIDENCE_DOUBT_CODES);
const RETAINED = new Set<string>(RETAINED_DOUBTS);

export function isConfidenceDoubtCode(value: unknown): value is ConfidenceDoubtCode {
  return typeof value === "string" && KNOWN.has(value);
}

/** Whether a retained doubt applies: the line is then no longer at high confidence. */
export function hasRetainedDoubt(doubts: readonly ConfidenceDoubtCode[]) {
  return doubts.some((code) => RETAINED.has(code));
}

export function isRetainedDoubt(code: ConfidenceDoubtCode) {
  return RETAINED.has(code);
}

/** `metadata.confidence` of a vector line as the worker writes it. */
export type ConfidenceMetadata = { rule_version: number; doubts: ConfidenceDoubtCode[] };

export function confidenceMetadata(doubts: readonly ConfidenceDoubtCode[]): ConfidenceMetadata {
  return { rule_version: CONFIDENCE_RULE_VERSION, doubts: [...doubts] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The doubts a line's metadata records, or null when it records none it can read (no `confidence`, or one without a
 * positive integer version or a list of doubts). Codes this version does not know are left out, in their order.
 */
export function readConfidenceDoubts(metadata: unknown): ConfidenceMetadata | null {
  if (!isRecord(metadata) || !isRecord(metadata.confidence)) return null;
  const { rule_version: version, doubts } = metadata.confidence;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || !Array.isArray(doubts)) return null;
  return { rule_version: version, doubts: [...new Set(doubts.filter(isConfidenceDoubtCode))] };
}

/**
 * Why a line is not at high confidence, as the user reads it: the labels of its retained doubts. A vector line
 * (`metadata.vector`) that records no doubts was read before the rule: its one reason says so, except for a room
 * surface (`metadata.vector.kind`), which has no doubt and would read the same again. Any other line: none.
 */
export function confidenceReasons(metadata: unknown): string[] {
  const read = readConfidenceDoubts(metadata);
  if (read) return read.doubts.filter(isRetainedDoubt).map((code) => CONFIDENCE_DOUBT_LABELS[code]);
  return isRecord(metadata) && isRecord(metadata.vector) && metadata.vector.kind !== "surface" ? [CONFIDENCE_DOUBT_LABELS[RULE_NOT_APPLIED]] : [];
}
