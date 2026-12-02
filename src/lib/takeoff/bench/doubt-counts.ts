import {
  CONFIDENCE_DOUBT_CODES, CONFIDENCE_RULE_VERSION, isRetainedDoubt, RETAINED_DOUBTS, type ConfidenceDoubtCode,
} from "@/lib/takeoff/confidence-doubts";
import { clopperPearson } from "@/lib/takeoff/bench/exact-interval";
import { measuredKey, measuredLengthsByScope } from "@/lib/takeoff/bench/measured";
import type { GuardTier } from "@/lib/takeoff/bench/rules";
import type { MeasuredTruthFile } from "@/lib/takeoff/bench/schemas";
import { withinTolerance, type FalsePositiveReason, type ItemRef, type KeyLabel, type KeyScore, type ScopeScore, type ScoreScope } from "@/lib/takeoff/bench/score";
import type { TakeoffItem } from "@/lib/takeoff/types";
import { VECTOR_INSULATION_CATEGORY, VECTOR_ITEM_CONFIDENCE } from "@/lib/takeoff/vectors/items";

// The bench counts the doubts (TI-749): per pass, a row per key read or expected of a scored scope, and per reference
// the keys at high confidence before and after the confidence rule, their errors and the keys each doubt marks.
// - Reference, who judges the key: `generator` when the dataset carries a generator.json (TI-747: the truth is the
//   generator's, keys absent from it are judged too); `measured` when the key has a length in truth/measured of its
//   plan (judged on that measurement at the length tolerance, not on the devis, as vector-report.ts judges it);
//   `provisional` when it rests on a provisional convention (TI-748); `devis` otherwise, a key absent from the truth of
//   a measured plan included (the measurement does not say it is not drawn).
// - Outcome: within, out_of_tolerance, missed, absent_from_truth (a key the truth lacks, or an unreadable line: each
//   its own key, as the confidence counter of score.ts counts it), out_of_score. Keys out of score count nowhere.
// - Level: the key's tier after the fixed rules, `high` when all its lines are, else its worst line's; null without a
//   line. `level_without_rule` gives each vector line the constant of before the rule (0.9 with DN and material, 0.5
//   without); `level` reads the confidence the rule wrote. A line the vision pass corrected keeps its reading's
//   doubts: its level without the rule takes that constant too.
// - An error is out_of_tolerance or absent_from_truth; at high confidence it is a silent error.
// The keys of one plan are no independent evidence: the exact interval treats them as such, and the plans are counted.

export const DOUBT_REFERENCES = ["generator", "measured", "devis", "provisional"] as const;
export type DoubtReference = (typeof DOUBT_REFERENCES)[number];
export type DoubtOutcome = "within" | "out_of_tolerance" | "missed" | "absent_from_truth" | "out_of_score";
const COUNTED_OUTCOMES = ["within", "out_of_tolerance", "missed", "absent_from_truth"] as const;

export type DoubtKeyRow = {
  scope: string;
  role: "truth" | "reserve";
  documents: string[];
  /** The plans of the scope its lines are read on: none for a key without a line. */
  read_on: string[];
  /** Null for an unreadable line (its `reason` says why). */
  key: KeyLabel | null;
  reason: FalsePositiveReason | null;
  reference: DoubtReference;
  outcome: DoubtOutcome;
  level_without_rule: GuardTier | null;
  level: GuardTier | null;
  doubts: ConfidenceDoubtCode[];
};

export type ReferenceSummary = {
  plans: number;
  keys: number;
  outcomes: Record<(typeof COUNTED_OUTCOMES)[number], number>;
  high_without_rule: { keys: number; errors: number };
  /** `plans`: the plans these keys are read on, fewer than the plans scored when some give no key at high confidence. */
  high_with_rule: { keys: number; plans: number; errors: number; interval_95: [number, number] | null };
  /** Keys within tolerance at high confidence without the rule, and those of them the rule keeps there. */
  coverage: { within_high_without_rule: number; kept_with_rule: number };
  doubts: Array<{ code: ConfidenceDoubtCode; retained: boolean; keys: number; errors: number }>;
};

export type PassDoubts = {
  rule_version: number;
  retained: readonly ConfidenceDoubtCode[];
  keys: DoubtKeyRow[];
  summary: Record<"main" | "reserve", Partial<Record<DoubtReference, ReferenceSummary>>>;
};

/** Who judges the keys of a run: the generator of the dataset, the hand measurements of its plans. */
export type DoubtJudges = { generator: boolean; measured: readonly MeasuredTruthFile[] };

/** The items of a document with the confidence of before the rule on its vector lines (the ones with doubts). */
export function confidenceWithoutRule(items: readonly TakeoffItem[], doubts: ReadonlyArray<readonly ConfidenceDoubtCode[] | null> | undefined) {
  if (!doubts) return items;
  return items.map((item, index) => {
    const own = doubts[index];
    if (!own) return item;
    // Before the rule an insulation line was always at the labelled constant, whatever its length had read.
    const read = item.category === VECTOR_INSULATION_CATEGORY || (!own.includes("DN_NOT_READ") && !own.includes("MATERIAL_NOT_READ"));
    return { ...item, confidence: read ? VECTOR_ITEM_CONFIDENCE.labelled : VECTOR_ITEM_CONFIDENCE.review };
  });
}

function levelOf(refs: readonly ItemRef[], tiers: ReadonlyMap<string, readonly GuardTier[]>): GuardTier | null {
  if (refs.length === 0) return null;
  const levels = refs.map(({ document, index }) => tiers.get(document)?.[index] ?? "rejected");
  return levels.every((level) => level === "high") ? "high" : levels.includes("rejected") ? "rejected" : "uncertain";
}

function doubtsOf(refs: readonly ItemRef[], doubts: ReadonlyMap<string, ReadonlyArray<readonly ConfidenceDoubtCode[] | null> | undefined>) {
  const present = new Set(refs.flatMap(({ document, index }) => doubts.get(document)?.[index] ?? []));
  return CONFIDENCE_DOUBT_CODES.filter((code) => present.has(code));
}

function outcomeOf(status: KeyScore["status"]): DoubtOutcome {
  return status === "ok" ? "within" : status;
}

const isError = (row: Pick<DoubtKeyRow, "outcome">) => row.outcome === "out_of_tolerance" || row.outcome === "absent_from_truth";

function summarize(rows: readonly DoubtKeyRow[]): ReferenceSummary {
  const counted = rows.filter((row) => row.outcome !== "out_of_score");
  const highWithout = counted.filter((row) => row.level_without_rule === "high");
  const highWith = counted.filter((row) => row.level === "high");
  const withinHigh = highWithout.filter((row) => row.outcome === "within");
  const errorsWith = highWith.filter(isError).length;
  return {
    plans: new Set(counted.flatMap((row) => row.documents)).size,
    keys: counted.length,
    outcomes: Object.fromEntries(COUNTED_OUTCOMES.map((outcome) => [outcome, counted.filter((row) => row.outcome === outcome).length])) as ReferenceSummary["outcomes"],
    high_without_rule: { keys: highWithout.length, errors: highWithout.filter(isError).length },
    high_with_rule: { keys: highWith.length, plans: new Set(highWith.flatMap((row) => row.read_on)).size, errors: errorsWith,
      interval_95: clopperPearson(errorsWith, highWith.length) },
    coverage: { within_high_without_rule: withinHigh.length, kept_with_rule: withinHigh.filter((row) => row.level === "high").length },
    doubts: CONFIDENCE_DOUBT_CODES.map((code) => {
      const marked = counted.filter((row) => row.doubts.includes(code));
      return { code, retained: isRetainedDoubt(code), keys: marked.length, errors: marked.filter(isError).length };
    }),
  };
}

/**
 * The doubts of a pass, from its scopes scored with their lines named (ScoreReadings.itemRefs), each document's doubts
 * and its lines' tiers after the fixed rules, with the rule's confidence and with the constant of before it.
 */
export function passDoubts(input: {
  scopes: readonly ScoreScope[];
  scored: readonly ScopeScore[];
  doubts: ReadonlyMap<string, ReadonlyArray<readonly ConfidenceDoubtCode[] | null> | undefined>;
  tiers: ReadonlyMap<string, readonly GuardTier[]>;
  tiersWithoutRule: ReadonlyMap<string, readonly GuardTier[]>;
  judges: DoubtJudges;
}): PassDoubts {
  const measured = measuredLengthsByScope(input.judges.measured, input.scopes.map((scope) => ({ id: scope.id, documents: scope.documents.map(({ id }) => id) })));
  const rows: DoubtKeyRow[] = [];
  for (const scope of input.scored) {
    if (scope.status !== "scored") continue;
    const lengths = measured.by_scope.get(scope.id);
    const row = (refs: readonly ItemRef[], fields: Pick<DoubtKeyRow, "key" | "reason" | "reference" | "outcome">): DoubtKeyRow => ({
      scope: scope.id, role: scope.role, documents: scope.documents, read_on: [...new Set(refs.map((ref) => ref.document))], ...fields,
      level_without_rule: levelOf(refs, input.tiersWithoutRule), level: levelOf(refs, input.tiers), doubts: doubtsOf(refs, input.doubts),
    });
    const absent: DoubtReference = input.judges.generator ? "generator" : "devis";
    for (const key of scope.keys) {
      const refs = key.item_refs ?? [];
      const length = key.key.kind === "network" && key.key.unit === "ml" ? lengths?.get(measuredKey(key.key)) : undefined;
      const reference: DoubtReference = input.judges.generator ? "generator" : length !== undefined ? "measured" : key.provisional ? "provisional" : "devis";
      let outcome = outcomeOf(key.status);
      if (reference === "measured" && length !== undefined && outcome !== "out_of_score") {
        outcome = key.status === "missed" || key.actual === null ? "missed" : withinTolerance("ml", length, key.actual) ? "within" : "out_of_tolerance";
      }
      rows.push(row(refs, { key: key.key, reason: null, reference, outcome }));
    }
    for (const group of scope.false_positives) {
      const refs = group.item_refs ?? [];
      // An unreadable line is a key of its own (score.ts): the lines of one reason share nothing but it.
      if (group.key === null) for (const ref of refs) rows.push(row([ref], { key: null, reason: group.reason, reference: absent, outcome: "absent_from_truth" }));
      else rows.push(row(refs, { key: group.key, reason: null, reference: absent, outcome: "absent_from_truth" }));
    }
  }
  const summary: PassDoubts["summary"] = { main: {}, reserve: {} };
  for (const [role, group] of [["main", "truth"], ["reserve", "reserve"]] as const) {
    for (const reference of DOUBT_REFERENCES) {
      const own = rows.filter((entry) => entry.role === group && entry.reference === reference);
      if (own.some((entry) => entry.outcome !== "out_of_score")) summary[role][reference] = summarize(own);
    }
  }
  return { rule_version: CONFIDENCE_RULE_VERSION, retained: RETAINED_DOUBTS, keys: rows, summary };
}

const REFERENCE_LABELS: Record<DoubtReference, string> = {
  generator: "générateur", measured: "relevé sur le plan", devis: "devis", provisional: "convention provisoire",
};
const ROLE_LABELS = { main: "hors réserve", reserve: "réserve" } as const;

function cell(value: string | number | null) {
  return String(value ?? "–").replace(/\|/g, "\\|");
}

function table(headers: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | null>>) {
  if (rows.length === 0) return "_Aucune ligne._";
  return [`| ${headers.join(" | ")} |`, `| ${headers.map(() => "---").join(" | ")} |`, ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`)].join("\n");
}

function interval(bounds: [number, number] | null) {
  if (bounds === null) return "–";
  const percent = (value: number) => (value * 100).toFixed(1).replace(".", ",");
  return `${percent(bounds[0])} à ${percent(bounds[1])} %`;
}

/** The section « Doutes et confiance élevée » of report.md: counts of keys only, never a length. */
export function renderDoubtsSection(doubts: PassDoubts): string[] {
  const entries = (["main", "reserve"] as const).flatMap((role) => DOUBT_REFERENCES.flatMap((reference) => {
    const summary = doubts.summary[role][reference];
    return summary ? [{ role, reference, summary }] : [];
  }));
  return [
    `### Doutes et confiance élevée (règle v${doubts.rule_version})`,
    "",
    "Une clé est à haute confiance quand toutes ses lignes le sont après les règles fixes. « Sans la règle » rend à chaque ligne "
      + "vectorielle l'ancienne constante (0,9 avec diamètre et matériau, 0,5 sinon) ; « avec la règle » lit la confiance que les doutes "
      + `retenus fixent (${doubts.retained.join(", ")}). Erreur : clé hors tolérance ou absente de la vérité (chaque ligne illisible compte `
      + "comme une clé) ; à haute confiance, c'est une erreur silencieuse. Les clés hors score ne comptent nulle part.",
    "",
    "Les clés d'un même plan ne sont pas des preuves indépendantes : l'intervalle exact (Clopper–Pearson, 95 %) les traite comme "
      + "indépendantes. « Plans » compte les plans notés ; « sur N plans » dit de combien d'entre eux viennent les clés à haute confiance "
      + "avec la règle.",
    "",
    table(["Rôle", "Référence", "Plans", "Clés", "Justes", "Hors tolérance", "Manquées", "Absentes de la vérité",
      "Haute confiance sans la règle (erreurs)", "Haute confiance avec la règle (erreurs), sur N plans", "Erreurs silencieuses avec la règle, IC 95 %",
      "Justes à haute confiance sans la règle (gardées avec)"], entries.map(({ role, reference, summary }) => [
      ROLE_LABELS[role], REFERENCE_LABELS[reference], summary.plans, summary.keys, summary.outcomes.within, summary.outcomes.out_of_tolerance,
      summary.outcomes.missed, summary.outcomes.absent_from_truth, `${summary.high_without_rule.keys} (${summary.high_without_rule.errors})`,
      `${summary.high_with_rule.keys} (${summary.high_with_rule.errors}) sur ${summary.high_with_rule.plans} plan${summary.high_with_rule.plans > 1 ? "s" : ""}`, interval(summary.high_with_rule.interval_95),
      `${summary.coverage.within_high_without_rule} (${summary.coverage.kept_with_rule})`,
    ])),
    "",
    "Clés que chaque doute marque, et parmi elles celles en erreur (un doute qu'aucune clé ne porte n'est pas listé).",
    "",
    table(["Rôle", "Référence", "Doute", "Retenu", "Clés", "En erreur"], entries.flatMap(({ role, reference, summary }) => summary.doubts
      .filter((entry) => entry.keys > 0)
      .map((entry) => [ROLE_LABELS[role], REFERENCE_LABELS[reference], entry.code, entry.retained ? "oui" : "non", entry.keys, entry.errors]))),
    "",
  ];
}
