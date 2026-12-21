import { DEFAULT_DOSSIER_SCOPE_INCLUSION, measurementPages } from "./scope-restrictions";
import type { StructuredCallFile } from "@/lib/ai/structured-call";
import { hasPassageContent, prescriptionPassage, scopeInstructionPassage, scopePassage } from "@/lib/takeoff/plan-reading-passages";
import type {
  TakeoffObjective, TakeoffPreparation, TakeoffPreparationSnapshot, TakeoffPreparationSource, TakeoffPreparationUnknown,
} from "@/lib/takeoff/preparation";

/**
 * M653-02 — what a reading of plans may receive, decided here and nowhere else.
 *
 * A reading measures the plans. Of the written technical pieces (the CCTP), it may also receive the technical
 * prescription, which says what an ouvrage is: the passages `prescriptionPassage` transmits, as text, never the piece
 * itself. A passage that carries a planned quantity, a price or a lump sum is withheld by that rule; a CCTP without
 * readable text, or of which no passage is transmitted, is not attached and not named: not among the references, not
 * among the pieces of the preparation either. The name of a CCTP attached is a passage like another: one the rule would
 * withhold (« CCTP_48_logements.pdf ») is replaced by the reference's rank. It never receives a DPGF, a
 * quote, a price schedule or an unclassified annex: neither their bytes, nor their text, nor their name, identifier or
 * indice, nor a reservation raised from them. Those pieces stay active sources of the preparation, open to the member in
 * the affaire. The comparison with the DPGF comes after the reading and does not read the sealed source: it reads the
 * DPGF imported in a quote version, or the reference quantity of the list of items.
 *
 * The rule reads the kind of each piece, never what a preparation checked: a preparation sealed before this rule that
 * retained its DPGF is read without it.
 *
 * Every model call that reads plans (the free extraction, the reading by items, a new measure, the proposal of items
 * from the dossier) builds from this module what it adds to the plans: the references to load
 * (`planReadingReferenceSources`), the only type a reference can be attached as (`PlanReadingReference`, made by `admit`
 * alone, from passages), the files of a call (`planReadingReferenceFiles`), the name a prompt gives each of them
 * (`planReadingReferenceNames`), and what a prompt may say of the preparation (`planReadingPreparation`,
 * `planReadingReservations`, `planReadingObjective`).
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

/**
 * What a reading receives of a passage of a reference of each kind: the passage to transmit, or null to withhold it,
 * read with the passage that follows it in the piece when it has one and the last one before it (either null: one its
 * reader did not read whole). A new kind of reference does not compile until its content is decided here.
 */
const TRANSMITTED_PASSAGE = {
  cctp: prescriptionPassage,
} as const satisfies Record<PlanReadingReferenceKind, (passage: string, next?: string | null, previous?: string | null) => string | null>;

/** What a reading is told of the content of a reference of each kind, in its prompt. */
const REFERENCE_PROVENANCE = {
  cctp: "Extraits de prescriptions techniques, en texte. Les passages qui portent une quantité, un prix ou un forfait n'y figurent pas.",
} as const satisfies Record<PlanReadingReferenceKind, string>;

/**
 * A line of the piece outside the passages a member retained, where it meets them: the first line with content of the
 * page that follows a retained page in the document, or the last line with content of the page before it, when that
 * page does not stand next to it among the passages (a page not retained, or retained elsewhere in the selection's
 * order). The rule reads it only as the continuation of the passage before it (`next`) or as the last passage before
 * the one after it (`previous`): it is never transmitted, never counted as withheld. `outside: null`: that page gives
 * no line read whole past its running lines (not read, unreadable, cut, without any line with content, or with running
 * lines only): the passage before it ends on an unknown continuation, and the one after it follows an unknown passage,
 * as after a line not read whole. A text without content (`outside: ""`) marks an edge of the document: nothing
 * follows the passage before it, nothing precedes the one after.
 * `running`: a running header or footer of that page (`PlanReadingRunningLine`), which stands, in the document's order,
 * between the retained page and that page's first (last) other line, given after (before) it.
 */
export type PlanReadingOutsideLine = { readonly outside: string | null; readonly running?: true };

/**
 * A line of a retained page that its reader found repeated, at the same rank from the top or from the bottom, on a
 * page beside it: a running header or footer (« Lot 12 - Plomberie », « Page 4/20 »). It is a passage like another,
 * transmitted or withheld by the rule and counted. It may stand between the two halves of a line a page break cut
 * (« Tube cuivre Ø 22 x 35 », « Page 4/20 », « Lot 12 - Plomberie », « m en vide sanitaire »): the rule also reads the
 * passages around it past it.
 */
export type PlanReadingRunningLine = { readonly running: string };

/**
 * What the reader of a piece read of it from its verified bytes: its passages in order, the smallest units it isolates
 * (a line of a text or of a PDF page, a row of a table). None for a piece without readable text. `null` stands where
 * the reader did not read whole what the piece prints (a line it cut, a page it did not read): it gives none of that
 * text, and the rule reads the passage before it as one whose continuation is unknown, and the passage after it as one
 * that follows an unknown passage. A `PlanReadingOutsideLine`
 * stands where the passages meet a page the member did not retain there, for the rule's reading of its neighbours alone.
 * A `PlanReadingRunningLine` is a passage the rule also reads past.
 * `unreadPages`: the retained pages it did not read whole (not read in the time allowed, unreadable, or cut at a bound).
 */
export type PlanReadingReferenceContent = {
  passages: readonly (string | null | PlanReadingOutsideLine | PlanReadingRunningLine)[]; unreadPages?: number;
};

/**
 * What the rule decided of a reference: the reference a reading attaches, or why it attaches none (`without`: the
 * piece has no readable text, or none of its passages is transmitted), and either way the passages it withheld and the
 * pages the piece's reader did not read whole.
 */
export type PlanReadingAdmission =
  | { reference: PlanReadingReference; withheld: number; unreadPages: number }
  | { reference: null; without: "text" | "prescription"; withheld: number; unreadPages: number };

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
    /** What the reading says of the content attached, for its prompt. */
    readonly provenance: string,
    readonly file: Readonly<{ data: string; mimeType: "text/plain" }>,
  ) {}

  /**
   * What a reading receives of this piece: null for a piece no reading receives (the caller attaches nothing, names
   * nothing, counts nothing), otherwise the rule's decision on its content.
   *
   * A reference is made of the passages the rule of its kind transmits, joined as text: no caller can attach the piece
   * itself, since nothing here takes its bytes. Without a transmitted passage there is no reference, and the caller
   * names nothing either.
   *
   * Each passage is read with the one that follows it and the last one before it. A line outside what the
   * member retained (`PlanReadingOutsideLine`) is read only as such a neighbour: none of its text is transmitted, and it
   * is not counted among the passages withheld.
   *
   * A passage is transmitted only if the rule transmits it twice: read with its immediate neighbours, and read with the
   * neighbours found past running headers and footers (a `PlanReadingRunningLine`, or a line outside flagged
   * `running`). Reading past them can only withhold more: a line wrongly taken for a header never lets through what its
   * immediate neighbours withhold.
   */
  static admit(piece: { kind: string; documentId: string; name: string; revision: string | null },
    content: PlanReadingReferenceContent): PlanReadingAdmission | null {
    if (planReadingRole(piece.kind) !== "reference") return null;
    const kind = piece.kind as PlanReadingReferenceKind;
    type Passage = PlanReadingReferenceContent["passages"][number];
    // The text of a passage of the piece, transmitted or withheld: a line, or a running line of a retained page.
    const own = (passage: Passage) => typeof passage === "string" ? passage
      : passage !== null && !("outside" in passage) ? passage.running : undefined;
    const read = content.passages.filter((passage) => { const text = own(passage); return text === undefined || hasPassageContent(text); });
    // What a neighbour gives the rule: its text, null when unknown (not read whole), nothing at an edge of the
    // document or of the piece.
    const neighbour = (passage: Passage | undefined) => {
      if (passage === undefined || passage === null || typeof passage === "string") return passage;
      if (!("outside" in passage)) return passage.running;
      if (passage.outside === null) return null;
      return hasPassageContent(passage.outside) ? passage.outside : undefined;
    };
    const running = (passage: Passage | undefined) => passage !== undefined && passage !== null && typeof passage !== "string"
      && passage.running !== undefined;
    // The nearest passage on one side, past running lines.
    const beyond = (index: number, step: 1 | -1) => {
      let at = index + step;
      while (running(read[at])) at += step;
      return read[at];
    };
    const transmitted = read.flatMap((passage, index) => {
      const text = own(passage);
      if (text === undefined) return [];
      const rule = TRANSMITTED_PASSAGE[kind];
      const told = rule(text, neighbour(read[index + 1]), neighbour(read[index - 1]));
      return told !== null && rule(text, neighbour(beyond(index, 1)), neighbour(beyond(index, -1))) !== null ? [told] : [];
    });
    const withheld = read.filter((passage) => own(passage) !== undefined).length - transmitted.length;
    const unreadPages = content.unreadPages ?? 0;
    if (!transmitted.length) return { reference: null, without: withheld ? "prescription" : "text", withheld, unreadPages };
    return { withheld, unreadPages, reference: new PlanReadingReference(kind, piece.documentId, piece.name, piece.revision,
      REFERENCE_PROVENANCE[kind], { data: Buffer.from(transmitted.join("\n"), "utf8").toString("base64"), mimeType: "text/plain" }) };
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

/**
 * The name a prompt gives each reference of a call, in their order: the name of its piece when the rule of its kind
 * transmits it whole, otherwise its rank among them. A file name is written by the same people as the piece and can
 * carry what the rule withholds (« CCTP_Lot12_Plomberie_48_logements.pdf »).
 */
export function planReadingReferenceNames(references: readonly PlanReadingReference[] | undefined): string[] {
  return (references ?? []).map((reference, index) => {
    if (!PlanReadingReference.made(reference)) {
      throw new Error("A piece that the reading rule did not admit cannot be named to a reading.");
    }
    return TRANSMITTED_PASSAGE[reference.kind](reference.name) === reference.name.trim()
      ? reference.name : `Pièce de référence ${index + 1}`;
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
 * `piece_missing` for one raised from a piece the preparation no longer knows; `content_withheld` for one raised from a
 * reference whose question or answer the rule of the reference's kind does not transmit whole: a reservation raised
 * from the CCTP is told as the CCTP is, and one that carries a planned quantity, a price or a lump sum is not. A
 * reservation a member wrote without a piece, or raised from a plan, is told as written. The preparation's screen says
 * it under each reservation from this same function.
 */
export type PlanReadingReservationReach = "told" | "piece_not_read" | "piece_missing" | "content_withheld";

export function planReadingReservationReach(sources: readonly TakeoffPreparationSource[],
  unknown: Pick<TakeoffPreparationUnknown, "id" | "source_document_id" | "question" | "answer" | "register_sources">): PlanReadingReservationReach {
  // A decision comparing plans stops travelling as soon as one of its reviewed inputs drops out.
  for (const binding of unknown.register_sources ?? []) {
    const matches = sources.filter(source => source.document_id === binding.document_id);
    const plan = matches[0];
    if (matches.length !== 1 || !plan.active || plan.kind !== "plan" ||
        plan.source_version !== binding.source_version || plan.revision !== binding.revision ||
        Boolean(measurementPages(plan).length) !== binding.measure) return "piece_missing";
  }
  const transmittedWhole = (kind: SourceKind, text: string | null | undefined) => {
    if (READING_ROLE_BY_KIND[kind] !== "reference" || !text?.trim()) return true;
    return TRANSMITTED_PASSAGE[kind as PlanReadingReferenceKind](text) === text.trim();
  };
  let reach: PlanReadingReservationReach = "told";
  for (const id of reservationPieces(unknown)) {
    // Every source of that identifier must be one a reading receives: the rule does not lean on the sealing's uniqueness.
    const kinds = sources.filter((source) => source.document_id === id).map(({ kind }) => kind);
    if (!kinds.length) return "piece_missing";
    if (kinds.some((kind) => planReadingRole(kind) === null)) return "piece_not_read";
    if (kinds.some((kind) => !transmittedWhole(kind, unknown.question) || !transmittedWhole(kind, unknown.answer))) reach = "content_withheld";
  }
  return reach;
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

/** A confirmed scope can include a proposal drawn from the dossier. Retain the same passages as from the CCTP. */
export function planReadingScope(scope: TakeoffPreparation["scope"]) {
  const passages = (values: string[]) => values.flatMap((value) => {
    const transmitted = scopePassage(value);
    return transmitted ? [transmitted] : [];
  });
  const instruction = scope.instruction && scopeInstructionPassage(scope.instruction.text);
  const inclusions = instruction ? scope.inclusions.filter(value => value !== DEFAULT_DOSSIER_SCOPE_INCLUSION) : scope.inclusions;
  return {
    ...(instruction && { instruction }),
    ...(scope.buildings ? { buildings: passages(scope.buildings) } : {}),
    lots: passages(scope.lots), networks: passages(scope.networks), levels: passages(scope.levels), zones: passages(scope.zones),
    inclusions: passages(inclusions), exclusions: passages(scope.exclusions), confirmed: scope.confirmed,
  };
}

/**
 * The preparation as the free extraction's prompt may serialize it, an allow-list: the objective as a reading is asked
 * it, the member's scope, conventions and profile, the reservations a reading is told, and the pieces it receives:
 * its plans, and the `references` its call attaches, under the name the prompt gives them. A reference the preparation
 * kept but of which nothing is attached (a CCTP without readable text a member confirmed) is not one of them.
 * A calibration is kept when the piece it names is one of those pieces. The dossier's brief context (texts the brief
 * drew from every piece of the dossier) is not part of it.
 */
export function planReadingPreparation(snapshot: TakeoffPreparationSnapshot, references: readonly PlanReadingReference[] | undefined) {
  const { preparation } = snapshot;
  const names = planReadingReferenceNames(references);
  const told = new Map((references ?? []).map((reference, index) => [reference.documentId, names[index]]));
  const sources = preparation.sources.filter((source) => source.active
    && (planReadingRole(source.kind) === "measured" || told.has(source.document_id)));
  const calibration = preparation.conventions.calibration;
  return {
    revision: snapshot.preparation_revision,
    ...planReadingObjective(preparation.objective),
    fromDossier: Boolean(preparation.provenance),
    scope: planReadingScope(preparation.scope),
    conventions: {
      ...preparation.conventions,
      calibration: calibration && (calibration.document_id === null
        || sources.some((source) => source.document_id === calibration.document_id)) ? calibration : null,
    },
    unknowns: planReadingReservations(preparation),
    profile: preparation.profile,
    sources: sources.map((source) => ({
      document_id: source.document_id, document_name: told.get(source.document_id) ?? source.document_name, kind: source.kind,
      revision: source.revision, pages: source.pages,
    })),
  };
}
