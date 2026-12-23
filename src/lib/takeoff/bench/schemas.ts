import { z } from "zod";

import { DN_KEY_PATTERN, knownDnKeys } from "@/lib/takeoff/diameters";
import {
  BENCH_LOTS,
  DOCUMENT_ID_PATTERN,
  DOCUMENT_KINDS,
  LINE_KINDS,
  ORGAN_CODES,
  PLAN_CAUSES,
  REVIEWED_PLAN_CAUSES,
  TRUTH_LOTS,
  UNITS,
  UNITS_BY_KIND,
} from "@/lib/takeoff/bench/keys";
import { OBJECT_KIND_KEY } from "@/lib/takeoff/object-reading/kinds";
import { MATERIAL_CODES, NETWORK_CODES } from "@/lib/takeoff/trade-keys";
import { freeTakeoffLevelLabel, TAKEOFF_PAGE_TYPES } from "@/lib/takeoff/page-triage";

// Schemas of the private takeoff bench dataset (TI-659). The dataset lives outside
// Git (`outputs/takeoff-bench-dataset/`): `manifest.json`, `raw/<id>.<ext>`,
// `truth/<id>.json`, `truth/noise.json`, and the optional `truth/pages/` (page
// types, owned by TI-663), `truth/groups/` (path-group classes, owned by
// TI-662), `truth/measured/` (lengths measured by hand on a plan, TI-662),
// `truth/tubes/` (every tube placed on its sheet, for takeoff:bench:tubes) and `truth/objects/` (every object, for
// takeoff:bench:objects). Objects are strict so that a misspelt field fails instead of being
// ignored; the pages and groups schemas stay minimal and open for their owners.

type Path = Array<string | number>;
type Ctx = z.RefinementCtx;

function addIssue(ctx: Ctx, path: Path, message: string) {
  // A copy: zod prefixes an issue's path in place, so issues sharing one array would stack their prefixes.
  ctx.addIssue({ code: "custom", path: [...path], message });
}

const Text = z.string().trim().min(1);
const NullableText = Text.nullable();

export const DocumentIdSchema = z.string().regex(
  DOCUMENT_ID_PATTERN,
  "must be an anonymous id <lot>-<kind>-<nn>, e.g. a-plan-01"
);

function knownCode<const T extends readonly [string, ...string[]]>(codes: T, name: string) {
  return z.enum(codes, {
    error: (issue) => issue.input === undefined
      ? `${name} is required`
      : `unknown ${name} ${JSON.stringify(issue.input)} (known keys: src/lib/takeoff/bench/keys.ts, src/lib/takeoff/trade-keys.ts)`,
  });
}

const DnSchema = z.string()
  .regex(DN_KEY_PATTERN, { message: "must look like \"DN 22\"", abort: true })
  .superRefine((value, ctx) => {
    if (!knownDnKeys(null).has(value)) {
      ctx.addIssue({
        code: "custom",
        message: `unknown ${value}: no series has this size (src/lib/takeoff/diameters.ts)`,
      });
    }
  });

// manifest.json

export const RAW_STATUSES = ["binary", "text_only", "failed"] as const;
export const DOCUMENT_ROLES = ["truth", "reserve", "no_truth", "load_test"] as const;
export const FILE_TYPES = ["pdf", "xlsx"] as const;

const StructureCheckSchema = z.strictObject({
  status: z.enum(["passed", "failed", "not_run"]),
  /** What was run, e.g. "pdfjs pages + %%EOF" or "unzip -tq". */
  method: NullableText,
  detail: NullableText,
});

const ScaleSchema = z.string().regex(/^1\/[1-9]\d*$/, "must look like \"1/50\"");

const PageRangeSchema = z.strictObject({
  from: z.number().int().min(1),
  to: z.number().int().min(1),
  level: NullableText,
  zone: NullableText,
  notes: NullableText.optional(),
});

export const ManifestDocumentSchema = z.strictObject({
  id: DocumentIdSchema,
  lot: z.enum(BENCH_LOTS),
  kind: z.enum(DOCUMENT_KINDS),
  drive_id: Text,
  original_title: Text,
  project: NullableText.optional(),
  file_type: z.enum(FILE_TYPES),
  /** Drive `fileSize` in bytes, recorded at inventory. */
  file_size: z.number().int().nonnegative().nullable(),
  /** Drive `modifiedTime`. */
  modified_time: z.iso.datetime({ offset: true }),
  raw_status: z.enum(RAW_STATUSES),
  raw_path: z.string().nullable(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, "must be a lowercase hexadecimal SHA-256").nullable(),
  structure_check: StructureCheckSchema,
  pages: z.number().int().min(1).nullable(),
  /** Paper format from the title block (A0, A1…), not the file type. */
  format: NullableText,
  /** Title-block scale, e.g. "1/50"; null for an unscaled schema or a sheet with several scales. */
  scale: ScaleSchema.nullable(),
  /** The scales of a sheet whose views have several (title block "as indicated"); scale is null then. */
  scales: z.array(ScaleSchema).min(2, "scales lists at least 2 scales (a single one goes in scale)").optional(),
  /** Title-block revision index (indice). */
  index: NullableText,
  vector: z.boolean().nullable(),
  ocg_count: z.number().int().nonnegative().nullable(),
  level: NullableText,
  zone: NullableText,
  /** Levels and zones by page range when one PDF holds several. */
  page_ranges: z.array(PageRangeSchema).optional(),
  /**
   * Workbook columns that truth sources cite, by their header as printed (one
   * quantity column per zone, for instance). A source names a column only from
   * this list, so that one cell never gets two names (a letter and a header).
   */
  columns: z.array(Text).min(1).optional(),
  role: z.enum(DOCUMENT_ROLES),
  reserve_stratum: z.enum(["raster", "vector"]).optional(),
  duplicate_of: DocumentIdSchema.nullable(),
  notes: NullableText,
}).superRefine((document, ctx) => {
  const [, lot, kind] = DOCUMENT_ID_PATTERN.exec(document.id) ?? [];
  if (lot !== document.lot) addIssue(ctx, ["id"], `id ${document.id} does not match lot ${document.lot}`);
  if (kind !== document.kind) addIssue(ctx, ["id"], `id ${document.id} does not match kind ${document.kind}`);

  const expectedPath = `raw/${document.id}.${document.file_type}`;
  if (document.raw_status === "binary") {
    if (document.raw_path !== expectedPath) addIssue(ctx, ["raw_path"], `a binary is stored at "${expectedPath}"`);
    if (document.sha256 === null) addIssue(ctx, ["sha256"], "a binary needs its SHA-256");
    if (document.file_size === null) addIssue(ctx, ["file_size"], "a binary needs the Drive fileSize");
    if (document.structure_check.status !== "passed") {
      addIssue(ctx, ["structure_check", "status"], "a binary must have passed its structure check");
    }
    if (document.file_type === "pdf" && document.pages === null) addIssue(ctx, ["pages"], "a binary PDF needs its page count");
  } else {
    if (document.raw_path !== null) {
      addIssue(ctx, ["raw_path"], `only a binary has a raw_path (it would be "${expectedPath}")`);
    }
    if (document.sha256 !== null) addIssue(ctx, ["sha256"], `a ${document.raw_status} document has no SHA-256`);
  }
  if (document.raw_status === "failed" && document.notes === null) {
    addIssue(ctx, ["notes"], "a failed download says what failed in notes");
  }
  if (document.reserve_stratum && (document.role !== "reserve" || document.file_type !== "pdf" || document.raw_status !== "binary" ||
    document.vector !== (document.reserve_stratum === "vector"))) {
    addIssue(ctx, ["reserve_stratum"], "the stratum describes a verified reserve PDF and matches its vector classification");
  }
  if (document.role === "reserve" && document.kind !== "plan" && document.kind !== "schema") {
    addIssue(ctx, ["role"], "only a plan or a schema is held in reserve");
  }
  if ((document.role === "load_test") !== (document.lot === "load")) {
    addIssue(ctx, ["role"], "the load_test role belongs to lot load, and only to it");
  }
  if (document.duplicate_of === document.id) addIssue(ctx, ["duplicate_of"], "a document does not duplicate itself");
  if (document.scales !== undefined) {
    if (document.scale !== null) addIssue(ctx, ["scales"], "with scales, scale is null: a sheet with several scales has no single one");
    if (new Set(document.scales).size !== document.scales.length) addIssue(ctx, ["scales"], "a scale is listed twice");
  }
  if (document.columns !== undefined) {
    if (document.file_type !== "xlsx") addIssue(ctx, ["columns"], "only a workbook declares columns");
    if (new Set(document.columns).size !== document.columns.length) addIssue(ctx, ["columns"], "a column is listed twice");
  }

  let previousEnd = 0;
  for (const [index, range] of (document.page_ranges ?? []).entries()) {
    if (range.from > range.to) addIssue(ctx, ["page_ranges", index], "from is after to");
    if (range.from <= previousEnd) addIssue(ctx, ["page_ranges", index], "page ranges are sorted and do not overlap");
    if (document.pages !== null && range.to > document.pages) {
      addIssue(ctx, ["page_ranges", index, "to"], `beyond the ${document.pages} pages of the document`);
    }
    previousEnd = Math.max(previousEnd, range.to);
  }
});

export const ManifestSchema = z.strictObject({
  schema_version: z.literal(1),
  reserve_version: z.literal(2).optional(),
  notes: NullableText.optional(),
  documents: z.array(ManifestDocumentSchema),
});

// ---------------------------------------------------------------------------
// Quantity keys, shared by truth lines and noise keys. One line per key; every
// field below is part of the key (with the lot C `phase`):
// - network: zone x level x network x material x DN x unit; the unit is the
//   devis cell's, so an insulation priced by surface is a calorifuge line in m2;
// - count: zone x level x network x organ x DN x unit, and material when the
//   devis names one. The network is kept, finer than TI-659's zone x organ x DN:
//   an EF valve and an ECS valve of one size are two lines, never added into
//   one by the truth. Aggregating counts by zone x organ x DN is the scorer's job
//   (TI-660). A count with no network (a WC) has network null;
// - surface: level x room x m2.

const keyShape = {
  kind: knownCode(LINE_KINDS, "kind"),
  zone: NullableText,
  level: NullableText,
  network: knownCode(NETWORK_CODES, "network").nullable(),
  material: knownCode(MATERIAL_CODES, "material").nullable(),
  dn: DnSchema.nullable(),
  organ: knownCode(ORGAN_CODES, "organ").nullable(),
  /** Printed room label; a label repeated on one level takes " #2", " #3" in reading order. */
  room: NullableText,
  unit: knownCode(UNITS, "unit"),
};

type QuantityKey = z.infer<z.ZodObject<typeof keyShape>>;

function checkKey(key: QuantityKey, ctx: Ctx) {
  const forbid = (field: keyof QuantityKey) => {
    if (key[field] !== null) addIssue(ctx, [field], `a ${key.kind} line has no ${field}`);
  };
  const need = (field: keyof QuantityKey) => {
    if (key[field] === null) addIssue(ctx, [field], `a ${key.kind} line needs its ${field}`);
  };
  if (key.kind === "network") {
    need("network");
    forbid("organ");
    forbid("room");
  } else if (key.kind === "count") {
    need("organ");
    forbid("room");
  } else {
    need("room");
    need("level");
    for (const field of ["network", "material", "dn", "organ"] as const) forbid(field);
  }
  if (!UNITS_BY_KIND[key.kind].includes(key.unit)) {
    addIssue(ctx, ["unit"], `unit ${key.unit} is not used by a ${key.kind} line (${UNITS_BY_KIND[key.kind].join(", ")})`);
  } else if (key.kind === "network" && key.unit === "m2" && key.material !== "calorifuge") {
    addIssue(ctx, ["unit"], "a network line in m2 is an insulation surface: its material is calorifuge");
  }
  if (key.dn !== null && key.material !== null && !knownDnKeys(key.material).has(key.dn)) {
    addIssue(ctx, ["dn"], `unknown ${key.dn} for material ${key.material} (src/lib/takeoff/diameters.ts)`);
  }
}

function keyIdentity(key: QuantityKey, phase: string | null = null) {
  return JSON.stringify([key.kind, key.zone, key.level, key.network, key.material, key.dn, key.organ, key.room,
    key.unit, phase]);
}

// ---------------------------------------------------------------------------
// Validation status of a truth line or group (TI-748). Optional: a line or a group without one is scored as before.
// - `à valider`: labelled by `labeled_by`, not validated yet;
// - `validé`: `validated_by` validated it on `validated_on`;
// - `convention provisoire`: the expectation rests on a convention nobody has decided yet. It states the convention in
//   one sentence, where it awaits its decision (`awaits`, e.g. « TI-702, point 5 ») and the answers it admits
//   (`admits`): the expectation itself (a group's class, a line's quantity), the abstention ABSTENTION (a group left to
//   review or answered « hors liste », a key nothing reads) and at most one other reading in debate (a class, or the
//   line's quantity under that reading). An admitted answer leaves the headline count and the verdicts and is counted
//   apart (score.ts, group-score.ts); any other answer is scored as usual, an error included.

export const TRUTH_VALIDATION_STATUSES = ["à valider", "validé", "convention provisoire"] as const;
export type TruthValidationStatus = (typeof TRUTH_VALIDATION_STATUSES)[number];
/** The abstention every provisional convention admits. */
export const ABSTENTION = "à revoir";

function validationSchema<const T extends z.ZodType>(answer: T, describe: string) {
  return z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("à valider"), labeled_by: Text }),
    z.strictObject({ status: z.literal("validé"), labeled_by: Text, validated_by: Text, validated_on: z.iso.date() }),
    z.strictObject({
      status: z.literal("convention provisoire"),
      labeled_by: Text,
      /** The convention, in one sentence. */
      convention: Text,
      admits: z.array(z.union([z.literal(ABSTENTION), answer], { error: `an admitted answer is the abstention « ${ABSTENTION} » or ${describe}` })),
      /** Where the convention awaits its decision, e.g. « TI-702, point 5 ». */
      awaits: Text,
    }),
  ], { error: (issue) => (issue.code === "invalid_union" && issue.note === "No matching discriminator"
    ? `unknown status: ${TRUTH_VALIDATION_STATUSES.join(", ")}` : undefined) });
}

/**
 * The admitted answers of a provisional convention: the expectation (when it has one), the abstention, and at most one
 * other reading. `same` compares two answers.
 */
function checkAdmits<T>(admits: ReadonlyArray<T | typeof ABSTENTION>, expected: T | null, same: (left: T, right: T) => boolean,
  describe: string, ctx: Ctx, path: Path) {
  const answers = admits.filter((answer): answer is T => answer !== ABSTENTION);
  if (!admits.includes(ABSTENTION)) addIssue(ctx, path, `admits the abstention « ${ABSTENTION} »`);
  if (admits.filter((answer) => answer === ABSTENTION).length > 1) addIssue(ctx, path, `« ${ABSTENTION} » is listed twice`);
  if (expected !== null && !answers.some((answer) => same(answer, expected))) addIssue(ctx, path, `admits the ${describe} itself`);
  const others = answers.filter((answer) => expected === null || !same(answer, expected));
  if (answers.length - others.length > 1) addIssue(ctx, path, `the ${describe} is listed twice`);
  if (others.length > 1) addIssue(ctx, path, "admits at most one other reading");
}

export const LineValidationSchema = validationSchema(z.number().nonnegative(), "a quantity");
export const GroupValidationSchema = validationSchema(Text, "a class");
export type LineValidation = z.infer<typeof LineValidationSchema>;
export type GroupValidation = z.infer<typeof GroupValidationSchema>;

// truth/<id>.json

/**
 * How a workbook row is numbered. `workbook`: the 1-based worksheet row, as a
 * spreadsheet shows it, only for a workbook whose binary is stored
 * (raw_status binary). `drive_text`: the 1-based record index in the Drive
 * read_file_content export of the sheet, which drops empty rows; required for a
 * text_only workbook, allowed for a stored one. One document is cited by one
 * basis across the dataset, so that one cell keeps one row number.
 */
export const ROW_BASES = ["workbook", "drive_text"] as const;
export type RowBasis = (typeof ROW_BASES)[number];

export const TruthSourceSchema = z.strictObject({
  document: DocumentIdSchema,
  /** Workbook sheet (onglet); required when the document is an XLSX. */
  sheet: NullableText,
  /** 1-based workbook row, numbered as row_basis says; required when the document is an XLSX. */
  row: z.number().int().min(1).nullable(),
  /** Required with a row, absent (or null) without one, as on a PDF source. */
  row_basis: z.enum(ROW_BASES, {
    error: (issue) => `unknown row_basis ${JSON.stringify(issue.input)} (workbook or drive_text)`,
  }).nullable().optional(),
  /**
   * Column header when one row holds several quantities (one per zone), as the
   * manifest declares it in the document's `columns`; never a column letter.
   * Absent: the whole row.
   */
  column: NullableText.optional(),
  /** 1-based PDF page; required when the document is a PDF (text layer). */
  page: z.number().int().min(1).nullable().optional(),
  /** Designation of the cell or printed text the quantity comes from. */
  text: Text,
}).superRefine((source, ctx) => {
  const basis = source.row_basis ?? null;
  if (source.row !== null && basis === null) {
    addIssue(ctx, ["row_basis"], "a row names its row_basis (workbook or drive_text)");
  }
  if (source.row === null && basis !== null) addIssue(ctx, ["row_basis"], "row_basis goes with a row: this source has none");
});

export type TruthSource = z.infer<typeof TruthSourceSchema>;

export const TruthLineSchema = z.strictObject({
  ...keyShape,
  /** Expected quantity over the truth file's scope; null only when ambiguous. */
  quantity: z.number().nonnegative().nullable(),
  source: TruthSourceSchema,
  /** Further cells summed into this key when the devis spreads it over several rows. */
  additional_sources: z.array(TruthSourceSchema).optional(),
  observable_on_plan: z.boolean(),
  /**
   * Why the plan cannot give the quantity. On a line not observable on the plan:
   * the reason of its exclusion, any of PLAN_CAUSES. On an observable line: one
   * of REVIEWED_PLAN_CAUSES, entered by hand after the review of a key the bench
   * missed (TI-660), which then counts as reviewed.
   */
  plan_cause: z.enum(PLAN_CAUSES).optional(),
  // Lot C (repeated modules), rule 7 of TI-659.
  devis_quantity: z.number().nonnegative().optional(),
  /** Modules the cited devis row prices, read on that row: two devis of one lot may count differently. */
  devis_modules: z.number().int().min(1).optional(),
  module_scope: z.enum(["module", "commun"]).optional(),
  phase: z.enum(["atelier", "chantier"]).optional(),
  ambiguous: z.boolean().optional(),
  /**
   * Why the line is ambiguous; it goes to the list for the reviewer. Reasons of
   * a known kind start with their code: `zone_overlap:` (drawn in a band two
   * zone plans share; the line keeps its zone's devis quantity),
   * `label_conflict:` (the plan and the devis disagree on a diameter or a label
   * of the key), `diameter_notation:` (a size notation the diameter table does
   * not map, e.g. a multilayer « 20x25 »). Any other reason is free text.
   */
  ambiguity_reason: Text.optional(),
  notes: Text.optional(),
  /** Who labelled the line and whether its expectation is validated or rests on a provisional convention (TI-748). */
  validation: LineValidationSchema.optional(),
}).superRefine((line, ctx) => {
  checkKey(line, ctx);
  if (line.validation?.status === "convention provisoire") {
    checkAdmits(line.validation.admits, line.quantity, (left, right) => Math.abs(left - right) <= QUANTITY_TOLERANCE(right),
      "line's quantity", ctx, ["validation", "admits"]);
  }
  if (line.observable_on_plan && line.plan_cause !== undefined
    && !(REVIEWED_PLAN_CAUSES as readonly string[]).includes(line.plan_cause)) {
    addIssue(ctx, ["plan_cause"], `an observable line takes the plan cause of a reviewed miss: ${REVIEWED_PLAN_CAUSES.slice(0, -1).join(", ")} `
      + `or ${REVIEWED_PLAN_CAUSES[REVIEWED_PLAN_CAUSES.length - 1]}`);
  }
  if (line.ambiguous === true && line.ambiguity_reason === undefined) {
    addIssue(ctx, ["ambiguity_reason"], "an ambiguous line says why");
  }
  if (line.ambiguous !== true && line.ambiguity_reason !== undefined) {
    addIssue(ctx, ["ambiguous"], "ambiguity_reason is set but ambiguous is not true");
  }
  if (line.quantity === null && line.ambiguous !== true) {
    addIssue(ctx, ["quantity"], "only an ambiguous line leaves its quantity null");
  }
});

export type TruthLine = z.infer<typeof TruthLineSchema>;

const QUANTITY_TOLERANCE = (expected: number) => Math.max(0.01, Math.abs(expected) * 1e-6);

function formatNumber(value: number) {
  return String(Number(value.toFixed(4)));
}

function checkModuleQuantity(line: TruthLine, modulesOnPlan: number | null, ctx: Ctx, index: number) {
  if (line.module_scope === undefined || line.devis_quantity === undefined) return;
  const ambiguous = line.ambiguous === true;
  if (line.module_scope === "commun") {
    if (!ambiguous && (line.quantity === null
      || Math.abs(line.quantity - line.devis_quantity) > QUANTITY_TOLERANCE(line.devis_quantity))) {
      addIssue(ctx, ["lines", index, "quantity"],
        `a commun line keeps the devis quantity ${formatNumber(line.devis_quantity)}, never divided`);
    }
    return;
  }
  if (modulesOnPlan === null || line.devis_modules === undefined) {
    if (!ambiguous) {
      addIssue(ctx, ["lines", index], "a module line without modules_on_plan or devis_modules is ambiguous");
    }
    return;
  }
  const expected = (line.devis_quantity * modulesOnPlan) / line.devis_modules;
  const formula = `${formatNumber(line.devis_quantity)} x ${modulesOnPlan} / ${line.devis_modules} = ${formatNumber(expected)}`;
  if (line.unit === "u" && Math.abs(expected - Math.round(expected)) > 1e-9) {
    if (!ambiguous) addIssue(ctx, ["lines", index], `${formula} is not a whole count: the line is ambiguous`);
    return;
  }
  if (!ambiguous && (line.quantity === null || Math.abs(line.quantity - expected) > QUANTITY_TOLERANCE(expected))) {
    addIssue(ctx, ["lines", index, "quantity"], `module line: devis x modules_on_plan / devis_modules, ${formula}`);
  }
}

export const TRUTH_SCOPES = ["document", "level", "lot"] as const;

export const TruthFileSchema = z.strictObject({
  schema_version: z.literal(1),
  lot: z.enum(TRUTH_LOTS),
  /** `document`: one plan, file named truth/<id>.json; `level`: every zone of one level; `lot`: the whole lot. */
  scope: z.enum(TRUTH_SCOPES),
  documents: z.array(DocumentIdSchema).min(1),
  /** Main source (devis, surfaces table, or the plan's own text layer). */
  source_document: DocumentIdSchema,
  /** Rules applied to build this file, in plain text. */
  rules: Text,
  /**
   * Lot C: modules drawn on this plan, counted on the plan (title block, title or
   * legend); 0 when the plan is known to draw none, null only when unknown.
   */
  modules_on_plan: z.number().int().nonnegative().nullable().optional(),
  modules_on_plan_source: NullableText.optional(),
  notes: NullableText.optional(),
  lines: z.array(TruthLineSchema),
}).superRefine((truth, ctx) => {
  if (new Set(truth.documents).size !== truth.documents.length) addIssue(ctx, ["documents"], "a document is listed twice");
  if (truth.lot === "c" && truth.modules_on_plan === undefined) {
    addIssue(ctx, ["modules_on_plan"], "required on lot c truth (null when unknown)");
  }
  if (truth.lot !== "c" && truth.modules_on_plan != null) {
    addIssue(ctx, ["modules_on_plan"], "a lot c field: only lot c truth carries it");
  }
  const seen = new Map<string, number>();
  for (const [index, line] of truth.lines.entries()) {
    const identity = keyIdentity(line, line.phase ?? null);
    const first = seen.get(identity);
    if (first === undefined) seen.set(identity, index);
    else addIssue(ctx, ["lines", index], `same key as lines[${first}]: one line per key, with additional_sources`);
    if (truth.lot === "c") {
      for (const field of ["devis_quantity", "module_scope", "phase"] as const) {
        if (line[field] === undefined) addIssue(ctx, ["lines", index, field], "required on lot c lines (rule 7)");
      }
    } else {
      // Module fields elsewhere would buy the module exemption of the one-use-per-cell
      // rule; phase (atelier / chantier) stays allowed in every lot.
      for (const field of ["devis_quantity", "devis_modules", "module_scope"] as const) {
        if (line[field] !== undefined) addIssue(ctx, ["lines", index, field], "a lot c field: only lot c lines carry it");
      }
    }
    checkModuleQuantity(line, truth.modules_on_plan ?? null, ctx, index);
  }
});

export type TruthFile = z.infer<typeof TruthFileSchema>;

// ---------------------------------------------------------------------------
// truth/noise.json: relative deviation per key between two revisions of the same
// devis on unchanged plans, never a raw quantity.

export const NoiseKeySchema = z.strictObject({
  ...keyShape,
  /** Part of the key, as on truth lines: workshop and site quantities of one key deviate separately. */
  phase: z.enum(["atelier", "chantier"]).optional(),
  /** (comparison - baseline) / baseline; null when undefined (zero baseline, key on one side only). */
  relative_deviation: z.number().nullable(),
  reason: NullableText,
}).superRefine((key, ctx) => {
  checkKey(key, ctx);
  if (key.relative_deviation === null && key.reason === null) {
    addIssue(ctx, ["reason"], "say why the deviation is undefined");
  }
});

export const NoiseFileSchema = z.strictObject({
  schema_version: z.literal(1),
  status: z.enum(["measured", "not_measured"]),
  reason: NullableText,
  baseline_document: DocumentIdSchema.nullable(),
  comparison_document: DocumentIdSchema.nullable(),
  documents: z.array(DocumentIdSchema),
  plan_index_same: z.boolean().nullable(),
  rules: Text,
  keys: z.array(NoiseKeySchema),
}).superRefine((noise, ctx) => {
  if (noise.status === "measured") {
    if (noise.baseline_document === null) addIssue(ctx, ["baseline_document"], "a measured noise names its baseline");
    if (noise.comparison_document === null) addIssue(ctx, ["comparison_document"], "a measured noise names its comparison");
    if (noise.baseline_document !== null && noise.baseline_document === noise.comparison_document) {
      addIssue(ctx, ["comparison_document"], "a measured noise compares two distinct revisions, not a document with itself");
    }
    if (noise.documents.length === 0) addIssue(ctx, ["documents"], "a measured noise names its plans");
    if (noise.plan_index_same !== true) addIssue(ctx, ["plan_index_same"], "noise is measured only on an unchanged plan index");
    if (noise.keys.length === 0) addIssue(ctx, ["keys"], "a measured noise has keys");
  } else {
    if (noise.reason === null) addIssue(ctx, ["reason"], "say why the noise was not measured");
    if (noise.keys.length > 0) addIssue(ctx, ["keys"], "a noise that was not measured has no keys");
  }
  const seen = new Map<string, number>();
  for (const [index, key] of noise.keys.entries()) {
    const identity = keyIdentity(key, key.phase ?? null);
    const first = seen.get(identity);
    if (first === undefined) seen.set(identity, index);
    else addIssue(ctx, ["keys", index], `same key as keys[${first}]`);
  }
});

export type NoiseFile = z.infer<typeof NoiseFileSchema>;

// ---------------------------------------------------------------------------
// truth/pages/<id>.json (page triage, TI-663): one file per binary PDF, every
// page once, the product's page types, level and zone normalised as the
// triage reads them (RDC, R+n, R-n, SSn; Zn) or null when none applies.
// `garder` is true for a kept type, a page of a document a quantity truth
// covers or cites, and an `ambigu` page (left out of the per-type precision).
// The agent labels (`labeled_by: "agent"`, `à valider`); Max validates.
// A document without PDF pages may have an empty file. truth/groups/<id>.json
// (path group classes, TI-662) stays minimal and open; its owner extends it.

export const PAGE_TRUTH_STATUSES = ["à valider", "validé", "ambigu"] as const;
// Exactly the tokens the triage writes: no leading zero (R+1, never R+01).
export const PAGE_TRUTH_LEVEL_PATTERN = /^(RDC|R[+-](?:0|[1-9]\d?)|SS(?:0|[1-9]\d?))$/;
export const PAGE_TRUTH_ZONE_PATTERN = /^Z(?:0|[1-9]\d?)$/;

// v1 treats sections as excludable. v2 retains them as complementary evidence.
export const PageTruthFileSchema = z.strictObject({
  schema_version: z.union([z.literal(1), z.literal(2)]),
  document: DocumentIdSchema,
  page_count: z.number().int().min(1).nullable(),
  labeled_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: Text.nullable().optional(),
  pages: z.array(z.strictObject({
    page: z.number().int().min(1),
    type: z.enum(TAKEOFF_PAGE_TYPES),
    // A free printed level (L00, GANTRY: TI-687) is written as the triage keeps it; « R + 1 » stays refused.
    niveau: z.string().refine((value) => PAGE_TRUTH_LEVEL_PATTERN.test(value) || freeTakeoffLevelLabel(value) === value,
      "niveau is RDC, R+n, R-n, SSn, a free printed label as written, or null").nullable(),
    zone: z.string().regex(PAGE_TRUTH_ZONE_PATTERN, "zone is Zn or null").nullable(),
    garder: z.boolean(),
    statut: z.enum(PAGE_TRUTH_STATUSES),
    labeled_by: Text,
    notes: Text.nullable().optional(),
  })),
});

/**
 * truth/groups/<id>.json (TI-662): document-specific correspondences, never in
 * Git. `groups`: a group id of the vector reading (`oc:<layer id>` or
 * `c:<#rrggbb>|w:<width>|d:<dash>`) and its class (a network code or mur,
 * cloison, fond, cotation, texte, autre), checked by the user. `calibrations`:
 * a page scale that stands for conventions.calibration (TI-662 §2) when the
 * cartouche scale cannot be verified by a cote, with its provenance.
 */
export const GroupTruthFileSchema = z.looseObject({
  schema_version: z.literal(1),
  document: DocumentIdSchema,
  groups: z.array(z.looseObject({
    page: z.number().int().min(1), group: Text, class: Text,
    /** TI-748; check.ts checks that the classes it admits are known. */
    validation: GroupValidationSchema.optional(),
  })),
  calibrations: z.array(z.strictObject({
    page: z.number().int().min(1),
    denominator: z.number().finite().positive().max(100_000),
    source: Text,
  })).optional(),
}).superRefine((file, ctx) => {
  for (const [index, entry] of file.groups.entries()) {
    if (entry.validation?.status !== "convention provisoire") continue;
    checkAdmits(entry.validation.admits, entry.class, (left, right) => left === right, "group's class", ctx,
      ["groups", index, "validation", "admits"]);
  }
});

/** The identity of a length key in a measurement: the fields of its truth key that a length has. */
export function measuredKey(key: { zone: string | null; level: string | null; network: string | null; material: string | null; dn: string | null }) {
  return JSON.stringify([key.zone, key.level, key.network, key.material, key.dn]);
}

/**
 * truth/measured/<id>.json (TI-662, decision of 11 Nov): the lengths of one plan measured by hand along the axis of
 * the drawn pipe, plan view only, without drop, allowance or rounding. A devis may price more pipe than the plan
 * draws; the bench then also judges the lengths of a measured plan on this file, beside the devis (measured.ts).
 * One line per length the scorer scores on the plan (zone, level, network, material, diameter, as on the truth
 * line); takeoff:bench:check refuses any other line and names a scored length left out. `length_m` is null when
 * the measurer could not follow the line on the plan: the key is then left to the devis. It is never 0.
 */
export const MeasuredTruthFileSchema = z.strictObject({
  schema_version: z.literal(1),
  document: DocumentIdSchema,
  /** The convention given to the person who measured. */
  method: Text,
  measured_by: Text,
  measured_on: z.iso.date(),
  notes: NullableText.optional(),
  lines: z.array(z.strictObject({
    zone: NullableText,
    level: NullableText,
    network: knownCode(NETWORK_CODES, "network"),
    material: knownCode(MATERIAL_CODES, "material").nullable(),
    dn: DnSchema.nullable(),
    length_m: z.number().positive().nullable(),
    notes: Text.optional(),
  })).min(1),
}).superRefine((measured, ctx) => {
  const seen = new Map<string, number>();
  for (const [index, line] of measured.lines.entries()) {
    const identity = measuredKey(line);
    const first = seen.get(identity);
    if (first === undefined) seen.set(identity, index);
    else addIssue(ctx, ["lines", index], `same key as lines[${first}]: one line per key`);
  }
});

const PagePointSchema = z.tuple([z.number(), z.number()]);
const TubeNetworkSchema = z.string().regex(/^[A-Z][A-Z0-9-]*$/, "a network is a code like EF or HW-S");

/**
 * truth/tubes/<id>.json: the tubes of one sheet, each where the plan draws it, for `takeoff:bench:tubes`. They come
 * from the designer's model or are traced by hand, on the whole sheet or inside `zone`. Every position is in page
 * points of raw/<id>.pdf as displayed (1/72 in, origin at the top left, y down), whose SHA-256 is given: positions
 * mean nothing on another revision. Plan view only: a vertical tube has no length on the sheet and is left out.
 */
export const TubeTruthFileSchema = z.strictObject({
  schema_version: z.literal(1),
  /** The name of the PDF, raw/<id>.pdf, and of this file. */
  document: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "is made of lowercase letters, digits and hyphens"),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, "must be a lowercase hexadecimal SHA-256"),
  page: z.number().int().min(1).default(1),
  /** Given to the reader, so that the comparison judges the tubes and not the reading of the scale. */
  scale: ScaleSchema,
  /** Where the tubes come from and what was left out. */
  method: Text,
  /** Networks this reference does not tell apart, e.g. [["EU", "EV", "EUV"], ["ECS", "RECS"]]; [] when it tells them all. */
  same_networks: z.array(z.array(TubeNetworkSchema).min(2)),
  /** How far a tube may be read from its reference and still be that tube: the accuracy of these positions, a pen's width at least. */
  tolerance_pt: z.number().min(0.25).max(20),
  /** The surveyed part of the sheet, a polygon; nothing is counted outside it. Absent: the whole sheet. */
  zone: z.array(PagePointSchema).min(3).optional(),
  tubes: z.array(z.strictObject({
    /** A code of trade-keys.ts, or another one for a network MergeOne does not know: its metres are never read right. */
    network: TubeNetworkSchema,
    /** The size the plan prints (22 for DN 22 or Ø 22); null when it prints none, and reading none is then right. */
    dn: z.number().int().positive().nullable(),
    /** The axis, a polyline. */
    points: z.array(PagePointSchema).min(2),
  })).min(1),
}).superRefine((truth, ctx) => {
  const codes = truth.same_networks.flat();
  if (new Set(codes).size !== codes.length) addIssue(ctx, ["same_networks"], "a network is listed twice");
});

const PageBoxSchema = z.tuple([z.number(), z.number(), z.number(), z.number()])
  .refine(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0, "a box is [left, top, right, bottom]");
const SheetNameSchema = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "is made of lowercase letters, digits and hyphens");
const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, "must be a lowercase hexadecimal SHA-256");
const ToleranceSchema = z.number().positive().max(5);

/**
 * truth/objects/<id>.json: the objects of one sheet, each where the plan draws it, for `takeoff:bench:objects`, with
 * the rule and the book of examples a reader is given. Positions follow the tubes' convention: page points of
 * raw/<id>.pdf as displayed, whose SHA-256 is given. An object a reader may name or miss without fault is « unsure »
 * or lies in a `neutral` box: it is neither found nor false.
 */
export const ObjectTruthFileSchema = z.strictObject({
  schema_version: z.literal(1),
  /** The name of the PDF, raw/<id>.pdf, and of this file. */
  document: SheetNameSchema,
  sha256: Sha256Schema,
  page: z.number().int().min(1).default(1),
  scale: ScaleSchema,
  /** Where the objects come from and what was left out. */
  method: Text,
  /** What is asked, by key: the rule a reader is given and how far from its centre an object may be placed. */
  kinds: z.record(z.string().regex(OBJECT_KIND_KEY, "must be a kind key such as siphon-de-sol"),
    z.strictObject({ label: Text, counts: Text, excludes: z.string(), tolerance_m: ToleranceSchema })),
  objects: z.array(z.strictObject({
    kind: z.string(), point: PagePointSchema, drawn: z.enum(["yes", "unsure"]),
    /** Kinds that also name it: such an answer is not false. */
    also: z.array(z.string()).min(1).optional(),
    /** Its own tolerance, when objects of its kind have very different sizes. */
    tolerance_m: ToleranceSchema.optional(),
  })),
  neutral: z.array(z.strictObject({ kinds: z.array(z.string()).min(1), box: PageBoxSchema })),
  /** The framed examples, in the order they are shown. One taken on this very page gives its object away: it is not scored. */
  book: z.array(z.strictObject({
    kind: z.string(), document: SheetNameSchema, page: z.number().int().min(1), box: PageBoxSchema, sentence: Text,
    /** Of another sheet than this one: its SHA-256, and its scale when it differs. */
    sha256: Sha256Schema.optional(), scale: ScaleSchema.optional(),
  })),
  /** Painted white before anything is sent: title block, legend, a note that names a company. */
  masks: z.array(PageBoxSchema),
  /** The surveyed part of the sheet, a polygon: read and counted inside it only. Absent: the whole sheet. */
  zone: z.array(PagePointSchema).min(3).optional(),
}).superRefine((truth, ctx) => {
  const known = (kind: string, path: Path) => {
    if (!Object.hasOwn(truth.kinds, kind)) addIssue(ctx, path, `unknown kind ${kind}: it is not in kinds`);
  };
  truth.objects.forEach((object, index) => [object.kind, ...(object.also ?? [])].forEach((kind) => known(kind, ["objects", index])));
  truth.neutral.forEach(({ kinds }, index) => kinds.forEach((kind) => known(kind, ["neutral", index])));
  truth.book.forEach((example, index) => {
    known(example.kind, ["book", index]);
    if (example.document !== truth.document && example.sha256 === undefined) addIssue(ctx, ["book", index, "sha256"], "is required for an example of another sheet");
  });
});

export type TubeTruthFile = z.infer<typeof TubeTruthFileSchema>;
export type ObjectTruthFile = z.infer<typeof ObjectTruthFileSchema>;
export type ManifestDocument = z.infer<typeof ManifestDocumentSchema>;
export type TakeoffBenchManifest = z.infer<typeof ManifestSchema>;
export type PageTruthFile = z.infer<typeof PageTruthFileSchema>;
export type GroupTruthFile = z.infer<typeof GroupTruthFileSchema>;
export type MeasuredTruthFile = z.infer<typeof MeasuredTruthFileSchema>;
