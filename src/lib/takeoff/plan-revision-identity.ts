import { z } from "zod";

export const planIdentitySchema = z.object({
  number: z.string().nullable(), building: z.string().nullable(), level: z.string().nullable(),
  discipline: z.string().nullable(), revision: z.string().nullable(),
}).strict();

const fingerprintSchema = z.object({ document_id: z.string().min(1), content_hash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const planRevisionDecisionSchema = z.object({
  left: fingerprintSchema, right: fingerprintSchema, choice: z.enum(["left", "right", "distinct"]),
}).strict();

export type PlanIdentity = z.infer<typeof planIdentitySchema>;
export type PlanRevisionDecision = z.infer<typeof planRevisionDecisionSchema>;

type PlanIdentitySource = {
  document_id: string; document_name: string; logical_document_id: string | null;
  content_hash: string | null; plan_identity?: PlanIdentity | null;
  declared_logical_document_id?: string | null;
  inferred_logical_reference?: boolean;
  plan_set_id?: string | null;
};

function normalized(value: string) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

const dateSuffix = /(?:^|[\s_-])(?:\d{4}[._-]\d{2}[._-]\d{2}|\d{2}[._-]\d{2}[._-]\d{4}|20\d{6})$/;
// A drawing number followed by a single index letter (« P-101_A », « P101 B »): enough to ask the member.
const drawingIndexSuffix = /^([a-z]+(?:[\s._-]?\d+)+)[\s_-]([a-z])$/;
const revisionSuffix = /(?:^|[\s_-])(?:indice|revision|rev|ind)[\s._-]*([a-z]\d{0,2}|\d{1,3})$/;

function filenameIdentity(name: string) {
  let stem = normalized(name).replace(/\.pdf$/, "");
  let revision: string | null = null;
  for (;;) {
    const next = stem.replace(dateSuffix, "").replace(revisionSuffix, (_, index: string) => {
      revision ??= index.toUpperCase();
      return "";
    }).replace(/[\s_-]+$/, "");
    if (next === stem) {
      const drawing = stem.match(drawingIndexSuffix);
      return { name: (drawing?.[1] ?? stem).replace(/[^a-z0-9]+/g, " ").trim(), revision,
        drawingIndex: drawing?.[2].toUpperCase() ?? null };
    }
    stem = next;
  }
}

export function readPlanFilenameRevision(name: string) {
  return filenameIdentity(name).revision;
}

function indexedFilenameIdentity(name: string, parsed: ReturnType<typeof filenameIdentity>): PlanIdentity | null {
  if (!/\.pdf$/i.test(name.trim()) || /^(?:dpgf|cctp|dqe|bpu|devis|bordereau|annexe|facture|courrier)\b/.test(parsed.name)) return null;
  const coded = parsed.name.match(/^([a-z][a-z0-9]*(?: [a-z0-9]{1,12}){4,9} \d{4,6}) ([a-z]\d{2})$/);
  const compact = /^[a-z]{1,14} ?[0-9]+(?: [a-z0-9]+){0,2}$/.test(parsed.name);
  const revision = parsed.revision ?? parsed.drawingIndex ?? coded?.[2].toUpperCase() ?? null;
  if (!coded && (!compact || (!revision && !/\d{2}/.test(parsed.name)))) return null;
  return { number: (coded?.[1] ?? parsed.name).replaceAll(" ", "-"), building: null, level: null, discipline: null, revision };
}

/** Use a compact drawing number or an indexed drawing filename as an intake hint. */
export function readIndexedPlanFilename(name: string): PlanIdentity | null {
  return indexedFilenameIdentity(name, filenameIdentity(name));
}

/** The two keys isSamePlanIdentity uses for files without a declared reference or a title block. */
export function readPlanFilenameMatchKeys(name: string) {
  const parsed = filenameIdentity(name);
  return { name: parsed.name, number: indexedFilenameIdentity(name, parsed)?.number ?? null };
}

export function inferPlanLogicalReference(source: PlanIdentitySource, confirmedSamePlan = false) {
  const identity = source.plan_identity;
  if (identity?.number && (identity.building || identity.level || identity.discipline)) {
    // Each part is named: a building « 1 » and a level « 1 » are two plans (values hold neither « : » nor « = »).
    return ["plan", identity.number, ...(["building", "level", "discipline"] as const).flatMap((part) =>
      identity[part] ? [`${({ building: "batiment", level: "niveau", discipline: "discipline" })[part]}=${identity[part]}`] : [])].join(":");
  }
  if (!confirmedSamePlan) return null;
  const name = identity?.number ?? filenameIdentity(source.document_name).name;
  return name ? `version:${source.plan_set_id ?? source.document_id}:${name}` : null;
}

/** The labels of a title block, on normalized text (lower case, no accents). */
export const PLAN_TITLE_BLOCK_LABELS = {
  number: "(?:(?:n[°o]|numero|reference)\\s*(?:(?:de|du)\\s+)?(?:plan|dessin)|(?:plan|dessin)\\s+n[°o])",
  building: "(?:batiment|bat[.])", level: "(?:niveau|etage)",
  discipline: "(?:discipline|corps d.etat)", revision: "(?:indice|revision|rev[.]?)",
} as const;
/** « Ind » names the index only where it starts a line and a colon follows (« Ind : C », « IND. : C »). */
const LINE_INDEX_LABEL = "(?:^|\\n)[ \\t]*ind[.]?[ \\t]*:[ \\t]*";
// Words that label a title block's fields: a value starting with one, or made of one, is the next label, not a value.
const TITLE_BLOCK_WORDS = new Set(["echelle", "ech", "date", "lot", "phase", "niveau", "niv", "etage", "folio", "planche", "indice",
  "ind", "revision", "rev", "plan", "dessin", "numero", "n°", "no", "reference", "ref", "batiment", "bat", "discipline", "format",
  "titre", "objet", "designation"]);
// A date written with slashes. Dotted or dashed numbers (« 11.01.02 », « 2026-15-03 ») are drawing or affaire numbers
// too often to be read as dates.
const DATE = /^\d{1,2}\/\d{1,2}\/(?:\d{2}|\d{4})$/;
// A French month, whole or cut to at least three letters (« jan. », « jui. », « décemb. », « novembre »): a number
// before it is the day of a date. A word that only starts like a month (« Janssen ») is none.
const MONTH_NAMES = ["janvier", "fevrier", "mars", "avril", "mai", "juin", "juillet", "aout", "septembre", "octobre", "novembre", "decembre"];
const monthPrefixes = (name: string) => name.slice(0, 3) + [...name.slice(3)].reduceRight((rest, letter) => `(?:${letter}${rest})?`, "");
const MONTH = `(?:${MONTH_NAMES.map(monthPrefixes).join("|")})[.]?(?=[ \\t]|\\n|$)`;
const SCALE = /^1\/\d{1,5}$/;
const INDEX_SHAPES = { letter: "[a-z]\\d{0,2}", digit: "\\d{1,3}" };
// The shape of the next index of a list: a letter alone, a letter and digits, or digits.
const listShape = (value: string) => /^\d/.test(value) ? "\\d{1,3}" : value.length === 1 ? "[a-z]" : "[a-z]\\d{1,2}";

function acceptsValue(label: keyof typeof PLAN_TITLE_BLOCK_LABELS, value: string, rest: string, colon: boolean) {
  if (label === "revision") {
    // An index followed on its line by others of its shape is one of a list (« Indice A B C », « Ind. : A | B | C »). After
    // « label : value », one more after a space alone may be the next line of a table that the PDF did not end
    // (« Indice : C » over « C 20/11/26 »). Set far away on the same baseline instead, past the « | » of the labelled
    // title block reader (`intake-title-block.ts`), that row makes a list and reads nothing.
    // A token cut by « / », or digits followed by a month, is a date (« 1   12/09/26 », « 2 - 12 sept. 2026 »), not the
    // next index: a letter is no day (« A - B jan. » stays a list); « à » and a word, its accent dropped by
    // normalization, is a status (« B - à vérifier »).
    const shape = listShape(value);
    const day = /^\d/.test(value) ? `(?![ \\t]+${MONTH})` : "";
    const next = (separator: string) => `[ \\t]*${separator}[ \\t]*(?!a[ \\t]+[a-z]{3,})${shape}(?=[ \\t|,;]|\\n|$)${day}`;
    return !new RegExp(`^(?:${next("[|/,;–-]")}|${next("")}${colon ? next("[|/,;–-]?") : ""})`).test(rest);
  }
  const first = value.split(/[ \t]/)[0].replace(/[.:]+$/, "");
  if (TITLE_BLOCK_WORDS.has(first) || DATE.test(value)) return false;
  return label !== "number" || (/\d/.test(value) && !SCALE.test(value));
}

export function readPlanTitleBlock(text: string): PlanIdentity | null {
  const labels = PLAN_TITLE_BLOCK_LABELS;
  const input = normalized(text);
  const read = (label: keyof typeof labels) => {
    const token = "[a-z0-9][a-z0-9+._/-]{0,39}";
    const value = label === "revision" ? `${INDEX_SHAPES.letter}|${INDEX_SHAPES.digit}`
      : label === "number" ? `[a-z]{1,14}[ \\t]+[0-9][a-z0-9+._/-]{0,24}|${token}` : token;
    const prefixes = [`(?:^|\\s)${labels[label]}(?:\\s*[:=]\\s*|[ \\t]+)`, ...(label === "revision" ? [LINE_INDEX_LABEL] : [])];
    const matches = prefixes.flatMap((prefix) => Array.from(input.matchAll(new RegExp(`${prefix}(${value})(?=\\s|$)`, "g"))));
    // A value that is no value of its label leaves the label in doubt, as two different values do.
    const values = new Set(matches.map((entry) => acceptsValue(label, entry[1], input.slice(entry.index + entry[0].length),
      /[:=]/.test(entry[0])) ? entry[1] : null));
    const [only] = values;
    return values.size === 1 ? only : null;
  };
  const identity = { number: read("number"), building: read("building"), level: read("level"), discipline: read("discipline"), revision: read("revision")?.toUpperCase() ?? null };
  return Object.values(identity).some(Boolean) ? identity : null;
}

export function getDeclaredPlanReference(source: PlanIdentitySource) {
  return source.declared_logical_document_id === undefined
    ? (source.inferred_logical_reference ? null : source.logical_document_id)
    : source.declared_logical_document_id;
}

export function isSamePlanIdentity(left: PlanIdentitySource, right: PlanIdentitySource) {
  const leftReference = getDeclaredPlanReference(left);
  const rightReference = getDeclaredPlanReference(right);
  if (leftReference && rightReference) {
    return normalized(leftReference) === normalized(rightReference);
  }
  const a = left.plan_identity;
  const b = right.plan_identity;
  if (a && b) {
    if ((["building", "level", "discipline", "number"] as const).some((key) => a[key] && b[key] && a[key] !== b[key])) return false;
    if (a.number && b.number) return true;
  }
  const name = filenameIdentity(left.document_name).name;
  return name !== "" && name === filenameIdentity(right.document_name).name;
}

function matches(source: PlanIdentitySource, fingerprint: PlanRevisionDecision["left"]) {
  return source.document_id === fingerprint.document_id && source.content_hash === fingerprint.content_hash;
}

export function validPlanRevisionDecisions(sources: readonly PlanIdentitySource[], decisions: readonly PlanRevisionDecision[]) {
  const byId = new Map(sources.map((source) => [source.document_id, source]));
  return decisions.filter(({ left, right }) => {
    const a = byId.get(left.document_id);
    const b = byId.get(right.document_id);
    return a && b && a !== b && matches(a, left) && matches(b, right) && isSamePlanIdentity(a, b);
  });
}

export function hasCyclicPlanRevisionDecisions(sources: readonly PlanIdentitySource[], choices: readonly PlanRevisionDecision[]) {
  const retainedBy = new Map<string, string[]>();
  for (const { left, right, choice } of validPlanRevisionDecisions(sources, choices)) {
    if (choice === "distinct") continue;
    const [retained, discarded] = choice === "left" ? [left, right] : [right, left];
    const successors = retainedBy.get(discarded.document_id) ?? [];
    successors.push(retained.document_id);
    retainedBy.set(discarded.document_id, successors);
  }
  const visiting = new Set<string>();
  const checked = new Set<string>();
  const visitsCycle = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (checked.has(id)) return false;
    visiting.add(id);
    if (retainedBy.get(id)?.some(visitsCycle)) return true;
    visiting.delete(id);
    checked.add(id);
    return false;
  };
  return [...retainedBy.keys()].some(visitsCycle);
}

export function findPlanRevisionConflicts<T extends PlanIdentitySource>(sources: readonly T[], choices: readonly PlanRevisionDecision[]) {
  const decisions = validPlanRevisionDecisions(sources, choices);
  const retained = sources.filter((source) => !decisions.some((decision) =>
    (decision.choice === "left" && matches(source, decision.right)) || (decision.choice === "right" && matches(source, decision.left))));
  const conflicts: [T, T][] = [];
  for (const [index, left] of retained.entries()) {
    for (const right of retained.slice(index + 1)) {
      if (!left.content_hash || !right.content_hash || left.content_hash === right.content_hash || !isSamePlanIdentity(left, right)) continue;
      if (decisions.some((decision) => (matches(left, decision.left) && matches(right, decision.right)) || (matches(right, decision.left) && matches(left, decision.right)))) continue;
      conflicts.push([left, right]);
    }
  }
  return conflicts;
}
