import type { StructuredCallFile } from "@/lib/ai/structured-call";
import type {
  TakeoffObjective, TakeoffPreparation, TakeoffPreparationSnapshot, TakeoffPreparationSource, TakeoffPreparationUnknown,
} from "@/lib/takeoff/preparation";

/**
 * M653-02 — what a reading of plans may receive, decided here and nowhere else.
 *
 * A reading measures the plans. It may also receive the written technical pieces (the CCTP), which say what an ouvrage
 * is. It never receives a DPGF, a quote, a price schedule or an unclassified annex: neither their bytes, nor their text,
 * nor their name, identifier or indice, nor a reservation raised from them. Those pieces stay active sources of the
 * preparation, open to the member in the affaire. The comparison with the DPGF comes after the reading and does not read
 * the sealed source: it reads the DPGF imported in a quote version, or the reference quantity of the list of items.
 *
 * The rule reads the kind of each piece, never what a preparation checked: a preparation sealed before this rule that
 * retained its DPGF is read without it.
 *
 * Every reading builds from this module what it adds to the plans it measures: the references to load
 * (`planReadingReferenceSources`), the only type a reference can be attached as (`PlanReadingReference`, made by `admit`
 * alone), the files of a call (`planReadingReferenceFiles`), and what a prompt may say of the preparation
 * (`planReadingPreparation`, `planReadingReservations`, `planReadingObjective`).
 *
 * The plans a job measures are not loaded from here: `loadPreparedPlanSource` selects the active pieces of kind `plan`
 * of the job's plan set itself. A file uploaded for one analysis (the former direct launch, which no screen starts any
 * more) is that analysis's own subject: it is read as the member submitted it.
 */

type SourceKind = TakeoffPreparationSource["kind"];

/**
 * What a reading receives of a piece of each kind: the plans it measures, a reference it reads beside them, or nothing.
 * A new kind of piece does not compile until it is decided here.
 */
const READING_ROLE_BY_KIND = {
  plan: "measured",
  cctp: "reference",
  dpgf: null,
  other: null,
} as const satisfies Record<SourceKind, "measured" | "reference" | null>;

type KindsOfRole<Role> = { [Kind in SourceKind]: (typeof READING_ROLE_BY_KIND)[Kind] extends Role ? Kind : never }[SourceKind];

/** The kinds of piece a reading receives beside its plans. */
export type PlanReadingReferenceKind = KindsOfRole<"reference">;

/** The role of a piece of this kind in a reading; null for a piece no reading receives (a kind unknown here too). */
export function planReadingRole(kind: string): "measured" | "reference" | null {
  return Object.hasOwn(READING_ROLE_BY_KIND, kind) ? READING_ROLE_BY_KIND[kind as SourceKind] : null;
}

/**
 * The active pieces of a preparation a reading attaches beside its plans. Every other active piece is left where it is,
 * for the member.
 */
export function planReadingReferenceSources<Source extends Pick<TakeoffPreparationSource, "kind" | "active">>(sources: readonly Source[]) {
  return sources.filter((source) => source.active && planReadingRole(source.kind) === "reference");
}

/** What the worker read of a reference from its verified bytes. */
export type PlanReadingReferenceContent = { data: Buffer; mimeType: "application/pdf" | "text/plain"; provenance: string };

/**
 * A reference as a reading attaches it. Only `admit` makes one, from the kind of its piece. Its private field makes the
 * type nominal: an object of the same shape is not one for the compiler, and `planReadingReferenceFiles` refuses at the
 * call a value that does not carry it.
 */
export class PlanReadingReference {
  readonly #admitted = true;

  private constructor(
    readonly kind: PlanReadingReferenceKind,
    readonly documentId: string,
    readonly name: string,
    readonly revision: string | null,
    /** What the reading says of the pages or sheets attached, for its prompt. */
    readonly provenance: string,
    readonly file: Readonly<{ data: string; mimeType: string }>,
  ) {}

  /**
   * The reference a reading attaches for this piece, or null when a reading does not receive it: the caller attaches
   * nothing then, and names nothing.
   *
   * What a reading receives of a piece's content is decided here as well. Today a CCTP is attached whole; a filter of
   * its passages returns the content kept, or null for a piece with nothing to attach. It is asynchronous for that
   * filter, which reads the text of a PDF.
   */
  static async admit(piece: { kind: string; documentId: string; name: string; revision: string | null },
    content: PlanReadingReferenceContent): Promise<PlanReadingReference | null> {
    if (planReadingRole(piece.kind) !== "reference") return null;
    return new PlanReadingReference(piece.kind as PlanReadingReferenceKind, piece.documentId, piece.name, piece.revision,
      content.provenance, { data: content.data.toString("base64"), mimeType: content.mimeType });
  }

  /** Whether `admit` made this value. */
  static made(value: unknown): value is PlanReadingReference {
    return typeof value === "object" && value !== null && #admitted in value && value.#admitted;
  }
}

/** The files of a call's references, in their order. A value `admit` did not make stops the call. */
export function planReadingReferenceFiles(references: readonly PlanReadingReference[] | undefined): StructuredCallFile[] {
  return (references ?? []).map((reference) => {
    if (!PlanReadingReference.made(reference)) {
      throw new Error("A piece that the reading rule did not admit cannot be attached to a reading.");
    }
    return { data: reference.file.data, mimeType: reference.file.mimeType };
  });
}

/** The pieces whose content a reservation may come from: `source_document_id`, and the piece a revision reservation names. */
function reservationPieces(unknown: Pick<TakeoffPreparationUnknown, "id" | "source_document_id">) {
  const revisionOf = unknown.id.startsWith("source_revision:") ? unknown.id.slice("source_revision:".length) : null;
  return [unknown.source_document_id, revisionOf].filter((id): id is string => Boolean(id));
}

/**
 * Whether a reading is told a reservation of the framing: `told` for one a member wrote without a piece, or raised from
 * a piece a reading may receive; `piece_not_read` for one raised from a piece no reading receives (a DPGF, an annex);
 * `piece_missing` for one raised from a piece the preparation no longer knows. The rule is the origin of the text, never
 * its content. The preparation's screen says it under each reservation from this same function.
 */
export type PlanReadingReservationReach = "told" | "piece_not_read" | "piece_missing";

export function planReadingReservationReach(sources: ReadonlyArray<Pick<TakeoffPreparationSource, "document_id" | "kind">>,
  unknown: Pick<TakeoffPreparationUnknown, "id" | "source_document_id">): PlanReadingReservationReach {
  for (const id of reservationPieces(unknown)) {
    // Every source of that identifier must be one a reading receives: the rule does not lean on the sealing's uniqueness.
    const kinds = sources.filter((source) => source.document_id === id).map(({ kind }) => kind);
    if (!kinds.length) return "piece_missing";
    if (kinds.some((kind) => planReadingRole(kind) === null)) return "piece_not_read";
  }
  return "told";
}

/**
 * The reservations of the framing a reading is told (`planReadingReservationReach`): one that is not told reaches it
 * neither by its question nor by its answer.
 *
 * Of a reservation told, a reading receives its question, its answer and its status, as the members wrote them: no
 * identifier, no person, no piece.
 */
export function planReadingReservations(preparation: Pick<TakeoffPreparation, "sources" | "unknowns">) {
  return preparation.unknowns.filter((unknown) => planReadingReservationReach(preparation.sources, unknown) === "told")
    .map((unknown) => ({ question: unknown.question, answer: unknown.answer, status: unknown.status }));
}

type SingleObjective = Exclude<TakeoffObjective, null | unknown[]>;

/**
 * Each objective as a reading is asked it. Comparing with the DPGF is the application's work after the reading: the
 * reading is asked the plans' quantities, and the objective's name does not reach it. Reading documentary quantities
 * is, for a reading, what the plans print.
 *
 * `alone`: the instruction is given for the objective chosen alone as well, because this rule changes what its key
 * means. The other objectives chosen alone are told by their key, as before this rule.
 */
const READING_OBJECTIVES = {
  measure_all: { key: "measure_all", instruction: null },
  count: { key: "count", instruction: "Dénombre les éléments repérables sur les plans, en unités." },
  measure_length: { key: "measure_length", instruction: "Mesure à l’axe les longueurs dessinées à partir de cotes ou d’une échelle vérifiable." },
  measure_area: { key: "measure_area", instruction: "Mesure les surfaces des zones indiquées à partir de cotes ou d’une échelle vérifiable." },
  extract_quantities: { key: "extract_quantities", alone: true,
    instruction: "Relève les quantités imprimées sur les plans (nomenclatures, tableaux, étiquettes) et conserve leur unité d’origine." },
  compare_dpgf: { key: "read_plan_quantities", alone: true,
    instruction: "Relève sur les plans les quantités des ouvrages du périmètre, avec l’unité et la preuve propres à chaque ouvrage." },
  prepare_purchase: { key: "prepare_purchase",
    instruction: "Prépare des quantités d’achat à partir des besoins relevés, avec les pertes, arrondis et conditionnements confirmés." },
  estimate: { key: "estimate", instruction: "Produit des quantités indicatives et rend explicites les hypothèses à valider." },
} as const satisfies Record<SingleObjective, { key: string; instruction: string | null; alone?: true }>;

/**
 * The objective of a preparation as a reading is told it: its keys (a single one, or the list of a combined objective)
 * and its instructions: one per objective of a combined objective, and for an objective chosen alone only the
 * instruction this rule requires (`alone`).
 */
export function planReadingObjective(objective: TakeoffObjective) {
  if (objective === null) return { objective: null, instructions: [] as string[] };
  const combined = Array.isArray(objective);
  const chosen: ReadonlyArray<{ key: string; instruction: string | null; alone?: true }> =
    (combined ? objective : [objective]).map((value) => READING_OBJECTIVES[value]);
  const keys = [...new Set(chosen.map((entry) => entry.key))];
  return {
    objective: combined ? keys : keys[0],
    instructions: chosen.flatMap((entry) => entry.instruction && (combined || entry.alone) ? [entry.instruction] : []),
  };
}

/**
 * The preparation as the free extraction's prompt may serialize it, an allow-list: the objective as a reading is asked
 * it, the member's scope, conventions and profile, the reservations a reading is told, and the pieces it receives.
 * A calibration is kept when the piece it names is one of those pieces. The dossier's brief context (texts the brief
 * drew from every piece of the dossier) is not part of it.
 */
export function planReadingPreparation(snapshot: TakeoffPreparationSnapshot) {
  const { preparation } = snapshot;
  const sources = preparation.sources.filter((source) => source.active && planReadingRole(source.kind) !== null);
  const calibration = preparation.conventions.calibration;
  return {
    revision: snapshot.preparation_revision,
    ...planReadingObjective(preparation.objective),
    fromDossier: Boolean(preparation.provenance),
    scope: preparation.scope,
    conventions: {
      ...preparation.conventions,
      calibration: calibration && (calibration.document_id === null
        || sources.some((source) => source.document_id === calibration.document_id)) ? calibration : null,
    },
    unknowns: planReadingReservations(preparation),
    profile: preparation.profile,
    sources: sources.map((source) => ({
      document_id: source.document_id, document_name: source.document_name, kind: source.kind,
      revision: source.revision, pages: source.pages,
    })),
  };
}
