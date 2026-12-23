import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { z } from "zod";

import { DOCUMENT_ID_PATTERN, type TruthLot } from "@/lib/takeoff/bench/keys";
import {
  ABSTENTION,
  GroupTruthFileSchema,
  ManifestDocumentSchema,
  ManifestSchema,
  MeasuredTruthFileSchema,
  NoiseFileSchema,
  ObjectTruthFileSchema,
  PageTruthFileSchema,
  TruthFileSchema,
  TubeTruthFileSchema,
  type GroupTruthFile,
  type ManifestDocument,
  type PageTruthFile,
  type RowBasis,
  measuredKey,
  type TruthFile,
  type TruthLine,
  type TruthSource,
  type TruthValidationStatus,
} from "@/lib/takeoff/bench/schemas";
import { scoredUnit } from "@/lib/takeoff/bench/item-keys";
import { buildScoreScopes, scopeLengthKeys, withinTolerance, type ScoreTruthFile } from "@/lib/takeoff/bench/score";
import { NETWORK_CODES, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { PARENT_NETWORK } from "@/lib/takeoff/vectors/legend";
import { pdfStructureError, xlsxStructureError } from "@/lib/takeoff/bench/structure";
import type { TakeoffPageType } from "@/lib/takeoff/page-triage";
import { isVectorClass } from "@/lib/takeoff/vectors/classify";
import { isNearWhite } from "@/lib/takeoff/vectors/colors";
import { isRasterExtraction } from "@/lib/takeoff/vectors/pipeline";
import { OTHER_CLASSES } from "@/lib/takeoff/vectors/vocabulary";

// Read-only check of the private takeoff bench dataset (TI-659): every binary
// matches its Drive size, its SHA-256 and a structure check (structure.ts); every
// truth file validates, refers to manifest documents of its own lot and uses known
// keys; every workbook row is numbered by a basis its download supports, one per
// document; no devis cell is split between plans or counted twice; truth/noise.json
// records the noise result; a hand measurement (truth/measured) names lengths its plan's truth scores; a tube or
// object reference (truth/tubes, truth/objects) is placed on the stored PDF. It reports every error with its file and JSON path, and
// never writes to the dataset. A truth plan whose download failed keeps its
// devis truth: it is listed in summary.truthWithoutBinary, and the bench skips it.

export type BenchIssue = { file: string; path: string; message: string };
export type BenchLotSummary = { lines: number; observable: number };
export type BenchCheckSummary = {
  documents: number;
  verifiedBinaries: number;
  truthFiles: number;
  truthLines: number;
  noise: "measured" | "not_measured" | "absent";
  pageFiles: number;
  groupFiles: number;
  measuredFiles: number;
  lots: Partial<Record<TruthLot, BenchLotSummary>>;
  /** Truth or reserve plans without a verified binary, whose truth comes from a devis. */
  truthWithoutBinary: string[];
  /** Truth lines and groups by validation status (TI-748); those without one are not counted. */
  statuses: { lines: Partial<Record<TruthValidationStatus, number>>; groups: Partial<Record<TruthValidationStatus, number>> };
};
export type BenchCheckResult = { ok: boolean; errors: BenchIssue[]; summary: BenchCheckSummary };

export function formatBenchIssue(issue: BenchIssue) {
  return `${issue.file}${issue.path ? `#${issue.path}` : ""}: ${issue.message}`;
}

function formatPath(segments: ReadonlyArray<PropertyKey>) {
  return segments.reduce<string>((out, segment) => typeof segment === "number"
    ? `${out}[${segment}]`
    : out ? `${out}.${String(segment)}` : String(segment), "");
}

const TRUTH_FILE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.json$/;
const MODULE_CLAIM_EPSILON = 1e-9;

type KnownDocument = { index: number; document: ManifestDocument };
/**
 * One use of a workbook row; `column` null means the whole row, which overlaps
 * every column. A module line claims `modules / devisModules` of the cell for
 * each of its `kinds`, the kinds of documents its file covers (plan, schema): a
 * file covering a plan and a schema charges both budgets.
 */
type CellUse = {
  file: string;
  path: string;
  column: string | null;
  module: boolean;
  claim: { modules: number; devisModules: number } | null;
  kinds: readonly string[];
  documents: ReadonlySet<string>;
};

/** The errno code of a file system error; null for any other error, which is a bug of the check. */
function errnoCode(error: unknown) {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" ? code : null;
}

class DatasetCheck {
  readonly errors: BenchIssue[] = [];
  readonly summary: BenchCheckSummary = {
    documents: 0, verifiedBinaries: 0, truthFiles: 0, truthLines: 0, noise: "absent", pageFiles: 0, groupFiles: 0, measuredFiles: 0, lots: {},
    truthWithoutBinary: [], statuses: { lines: {}, groups: {} },
  };
  /** Every id the manifest lists, even on an entry that fails its schema. */
  readonly knownIds = new Set<string>();
  readonly documents = new Map<string, KnownDocument>();
  readonly coverage = new Set<string>();
  /** raw_path of every manifest entry, valid or not, so that only unnamed files are reported. */
  readonly listedRawPaths = new Set<string>();
  readonly cells = new Map<string, CellUse[]>();
  /** The first row basis each workbook is cited by: one document keeps one numbering of its rows. */
  readonly rowBases = new Map<string, { basis: RowBasis; at: string }>();
  readonly truthWithoutBinary = new Set<string>();
  /** PDF pages a quantity truth line cites as its source: a page truth keeps them. */
  readonly citedPages = new Map<string, Set<number>>();
  countStatus(kind: "lines" | "groups", status: TruthValidationStatus | undefined) {
    if (status !== undefined) this.summary.statuses[kind][status] = (this.summary.statuses[kind][status] ?? 0) + 1;
  }
  /** The quantity truths in schema: a hand measurement is checked against the keys the scorer builds from them. */
  readonly truths: ScoreTruthFile[] = [];
  readonly reserveV2 = new Set<string>();
  coverageComplete = true;

  constructor(readonly root: string) {}

  error(file: string, segments: ReadonlyArray<PropertyKey>, message: string) {
    this.errors.push({ file, path: formatPath(segments), message });
  }

  zodErrors(file: string, error: z.ZodError, prefix: ReadonlyArray<PropertyKey> = []) {
    for (const issue of error.issues) this.error(file, [...prefix, ...issue.path], issue.message);
  }

  async readJson(file: string): Promise<{ value: unknown } | null> {
    let source: string;
    try {
      source = await readFile(path.join(this.root, file), "utf8");
    } catch (error) {
      const code = errnoCode(error);
      if (code === null) throw error;
      this.error(file, [], code === "ENOENT" ? "missing" : `unreadable (${code})`);
      return null;
    }
    try {
      return { value: JSON.parse(source) as unknown };
    } catch (error) {
      this.error(file, [], `invalid JSON: ${(error as Error).message}`);
      return null;
    }
  }

  async listDirectory(directory: string) {
    try {
      return (await readdir(path.join(this.root, directory), { withFileTypes: true }))
        .filter((entry) => !entry.name.startsWith("."))
        .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    } catch (error) {
      const code = errnoCode(error);
      if (code === null) throw error;
      if (code !== "ENOENT" && code !== "ENOTDIR") this.error(directory, [], `unreadable directory (${code})`);
      return null;
    }
  }

  reference(file: string, segments: ReadonlyArray<PropertyKey>, id: string) {
    if (!this.knownIds.has(id)) {
      this.error(file, segments, `${id} is not in the manifest`);
      return null;
    }
    return this.documents.get(id)?.document ?? null;
  }
}

async function checkBinary(check: DatasetCheck, { index, document }: KnownDocument) {
  const file = document.raw_path as string;
  const absolute = path.join(check.root, file);
  let bytes: Buffer;
  try {
    const stats = await lstat(absolute);
    if (!stats.isFile()) {
      check.error(file, [], "not a regular file (store the file itself, not a link or a folder)");
      return;
    }
    bytes = await readFile(absolute);
  } catch (error) {
    const code = errnoCode(error);
    if (code === null) throw error;
    check.error(file, [], code === "ENOENT" ? `missing, while documents[${index}] says binary` : `unreadable (${code})`);
    return;
  }
  let verified = true;
  if (bytes.length !== document.file_size) {
    check.error(file, [], `size ${bytes.length} bytes differs from the Drive fileSize ${document.file_size}`);
    verified = false;
  } else if (createHash("sha256").update(bytes).digest("hex") !== document.sha256) {
    check.error(file, [], `SHA-256 differs from documents[${index}].sha256`);
    verified = false;
  }
  const structure = document.file_type === "pdf"
    ? await pdfStructureError(bytes, document.pages)
    : xlsxStructureError(bytes);
  if (structure) {
    check.error(file, [], structure);
    verified = false;
  }
  if (verified && check.reserveV2.has(document.id)) {
    const stratum = document.reserve_stratum;
    let hasDrawing = false;
    let matchesStratum = true;
    try {
      const { extractVectorPage } = await import("@/lib/takeoff/vectors/extraction");
      for (let page = 1; page <= (document.pages ?? 0); page += 1) {
        const extraction = await extractVectorPage(bytes, page, { includeFilledSymbols: stratum === "vector" });
        const raster = isRasterExtraction(extraction);
        if (raster !== (stratum === "raster")) { matchesStratum = false; break; }
        if (hasDrawing || raster) {
          hasDrawing = true;
          continue;
        }
        const hiddenLayers = new Set(extraction.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
        hasDrawing = extraction.paths.some(({ group }) => {
          const { layer, color, knockout } = extraction.groups[group];
          return !knockout && !isNearWhite(color) && (layer === null || !hiddenLayers.has(layer));
        });
      }
    } catch (error) {
      check.error(file, [], `cannot verify the reserve stratum: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!matchesStratum || !hasDrawing) {
      check.error(file, [], `no ${stratum} drawing found in the declared reserve PDF`);
      return;
    }
  }
  if (verified) check.summary.verifiedBinaries += 1;
}

async function checkManifest(check: DatasetCheck) {
  const file = "manifest.json";
  const json = await check.readJson(file);
  if (!json) return false;
  const raw = json.value as { documents?: unknown } | null;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.documents)) {
    check.error(file, ["documents"], "the manifest is an object with a documents array");
    return false;
  }
  // Documents are parsed one by one below, so that one bad entry does not hide the others.
  const { documents: entries, ...header } = raw as { documents: unknown[] };
  const parsedHeader = ManifestSchema.omit({ documents: true }).safeParse(header);
  if (!parsedHeader.success) check.zodErrors(file, parsedHeader.error);

  const driveIds = new Map<string, number>();
  for (const [index, entry] of entries.entries()) {
    const { id, raw_path: rawPath } = (entry ?? {}) as { id?: unknown; raw_path?: unknown };
    if (typeof id === "string" && DOCUMENT_ID_PATTERN.test(id)) {
      if (check.knownIds.has(id)) check.error(file, ["documents", index, "id"], `${id} is listed twice`);
      check.knownIds.add(id);
    }
    if (typeof rawPath === "string") check.listedRawPaths.add(rawPath);
    const parsed = ManifestDocumentSchema.safeParse(entry);
    if (!parsed.success) {
      check.zodErrors(file, parsed.error, ["documents", index]);
      continue;
    }
    const document = parsed.data;
    if (!check.documents.has(document.id)) check.documents.set(document.id, { index, document });
    const sameDrive = driveIds.get(document.drive_id);
    if (sameDrive !== undefined) check.error(file, ["documents", index, "drive_id"], `same drive_id as documents[${sameDrive}]`);
    else driveIds.set(document.drive_id, index);
  }
  check.summary.documents = entries.length;
  if (parsedHeader.success && parsedHeader.data.reserve_version === 2) {
    const reserve = [...check.documents.values()].filter(({ document }) => document.role === "reserve");
    const idsByHash = new Map<string, string>();
    const nonReserveDuplicates = new Set<string>();
    for (const { document } of check.documents.values()) {
      if (document.role === "reserve") continue;
      if (document.sha256) idsByHash.set(document.sha256, document.id);
      if (document.duplicate_of) nonReserveDuplicates.add(document.duplicate_of);
    }
    for (const { index, document } of reserve) {
      if (!document.reserve_stratum) {
        check.error(file, ["documents", index, "reserve_stratum"], "every reserve v2 document declares a raster or vector stratum");
        continue;
      }
      check.reserveV2.add(document.id);
      if (document.duplicate_of || nonReserveDuplicates.has(document.id)) {
        check.error(file, ["documents", index, "duplicate_of"], "a reserve v2 PDF cannot be a known copy of another input");
      }
      if (document.sha256) {
        const previous = idsByHash.get(document.sha256);
        if (previous) check.error(file, ["documents", index, "sha256"], `the reserve repeats the PDF of ${previous}`);
        else idsByHash.set(document.sha256, document.id);
      }
    }
    if (reserve.filter(({ document }) => document.reserve_stratum === "raster").length < 5) {
      check.error(file, ["documents"], "reserve v2 requires at least five raster PDFs");
    }
    if (!reserve.some(({ document }) => document.reserve_stratum === "vector")) {
      check.error(file, ["documents"], "reserve v2 requires at least one vector PDF");
    }
  }


  for (const { index, document } of check.documents.values()) {
    if (document.duplicate_of !== null) check.reference(file, ["documents", index, "duplicate_of"], document.duplicate_of);
  }
  return true;
}

async function checkRawDirectory(check: DatasetCheck) {
  // The schema pins a binary's raw_path to raw/<id>.<ext>: nothing outside raw/ is read.
  for (const known of check.documents.values()) {
    if (known.document.raw_status === "binary") await checkBinary(check, known);
  }
  for (const entry of (await check.listDirectory("raw")) ?? []) {
    const file = `raw/${entry.name}`;
    if (!check.listedRawPaths.has(file)) {
      check.error(file, [], "not listed in the manifest (raw files are named <anonymous id>.<ext>)");
    }
  }
}

function zonesAndLevels(documents: readonly ManifestDocument[]) {
  const zones = new Set<string>();
  const levels = new Set<string>();
  for (const document of documents) {
    for (const scope of [document, ...(document.page_ranges ?? [])]) {
      if (scope.zone !== null) zones.add(scope.zone);
      if (scope.level !== null) levels.add(scope.level);
    }
  }
  return { zones, levels };
}

function isTruthPlan(document: ManifestDocument) {
  return (document.role === "truth" || document.role === "reserve")
    && (document.kind === "plan" || document.kind === "schema");
}

/** A level truth holds every zone of its level, a lot truth every plan of its lot (TI-659 section 6). */
function checkScopeCompleteness(check: DatasetCheck, file: string, truth: TruthFile, covered: readonly ManifestDocument[]) {
  let level: string | null = null;
  if (truth.scope === "level") {
    const levels = new Set(covered.map((document) => document.level));
    if (levels.size !== 1 || levels.has(null)) {
      check.error(file, ["documents"], "a level truth covers documents of one level");
      return;
    }
    [level] = levels;
  } else if (truth.scope !== "lot") {
    return;
  }
  const missing = [...check.documents.values()]
    .map(({ document }) => document)
    .filter((document) => document.lot === truth.lot && isTruthPlan(document)
      && (level === null || document.level === level) && !truth.documents.includes(document.id))
    .map((document) => document.id);
  if (missing.length > 0) {
    const scope = level === null ? `lot ${truth.lot}` : `level ${level} of lot ${truth.lot}`;
    check.error(file, ["documents"], `a ${truth.scope} truth covers every truth or reserve plan of ${scope}: `
      + `${missing.join(", ")} missing`);
  }
}

/** A source is a devis or surfaces table of the truth's lot, or the text layer of a plan the truth covers. */
function checkSourceDocument(check: DatasetCheck, file: string, segments: ReadonlyArray<PropertyKey>, truth: TruthFile,
  id: string) {
  const document = check.reference(file, segments, id);
  if (!document) return null;
  if (document.lot !== truth.lot) {
    check.error(file, segments, `${id} belongs to lot ${document.lot}: a lot ${truth.lot} truth reads its own lot's sources`);
  }
  if ((document.kind === "plan" || document.kind === "schema") && !truth.documents.includes(id)) {
    check.error(file, segments, `${id} is a ${document.kind}, not a document of this truth: `
      + "a plan's text layer is a source only of its own truth");
  }
  return document;
}

function checkTruthDocuments(check: DatasetCheck, file: string, truth: TruthFile) {
  const stem = path.posix.basename(file, ".json");
  if (truth.scope === "document" && (truth.documents.length !== 1 || truth.documents[0] !== stem)) {
    check.error(file, ["scope"], "a document truth covers one document and is named truth/<that id>.json");
  }
  const source = checkSourceDocument(check, file, ["source_document"], truth, truth.source_document);
  if (source?.raw_status === "failed") check.error(file, ["source_document"], `${truth.source_document} failed to download`);
  const covered: ManifestDocument[] = [];
  for (const [index, id] of truth.documents.entries()) {
    const document = check.reference(file, ["documents", index], id);
    if (!document) continue;
    covered.push(document);
    if (document.role !== "truth" && document.role !== "reserve") {
      check.error(file, ["documents", index], `${id} has role ${document.role}: no truth file covers it`);
    }
    if (document.kind !== "plan" && document.kind !== "schema") {
      check.error(file, ["documents", index], `${id} is a ${document.kind}: truth covers plans and schemas`);
    }
    if (document.raw_status !== "binary") {
      // Its devis truth stays valid: the bench skips the plan until a binary is stored.
      if (source?.kind === "devis" || source?.kind === "surfaces") {
        check.truthWithoutBinary.add(id);
      } else {
        check.error(file, ["documents", index], `${id} has no verified binary: only a devis or surfaces table `
          + "can be the source of its truth, not its own text layer");
      }
    }
    if (document.lot !== truth.lot) check.error(file, ["documents", index], `${id} belongs to lot ${document.lot}`);
  }
  const roles = new Set(covered.map((document) => document.role));
  if (roles.has("reserve") && roles.has("truth")) {
    check.error(file, ["documents"], "documents mix reserve and truth roles: a reserve is held out whole");
  }
  checkScopeCompleteness(check, file, truth, covered);
  return covered;
}

function lineSources(line: TruthLine, index: number) {
  return [
    { source: line.source, segments: ["lines", index, "source"] },
    ...(line.additional_sources ?? []).map((source, position) => ({
      source, segments: ["lines", index, "additional_sources", position],
    })),
  ];
}

/**
 * A workbook row is numbered as the source's row_basis says: worksheet rows only
 * on a stored binary, Drive text records otherwise, and one basis per document
 * so that one cell keeps one row number across the dataset.
 */
function checkRowBasis(check: DatasetCheck, file: string, segments: ReadonlyArray<PropertyKey>, source: TruthSource,
  document: ManifestDocument) {
  const basis = source.row_basis ?? null;
  if (basis === null) return;
  const at = [...segments, "row_basis"];
  if (document.file_type !== "xlsx") {
    check.error(file, at, `${source.document} is a PDF: a row basis numbers workbook rows`);
    return;
  }
  if (document.raw_status === "failed") return;
  if (basis === "workbook" && document.raw_status !== "binary") {
    check.error(file, at, `${source.document} is ${document.raw_status}: no stored binary shows its worksheet rows, `
      + "cite them by drive_text");
    return;
  }
  const first = check.rowBases.get(source.document);
  if (first === undefined) {
    check.rowBases.set(source.document, { basis, at: `${file}#${formatPath(segments)}` });
  } else if (first.basis !== basis) {
    check.error(file, at, `${source.document} rows are cited by ${first.basis} row in ${first.at}: `
      + "one row basis per document, so that one cell keeps one row number");
  }
}

function checkTruthLines(check: DatasetCheck, file: string, truth: TruthFile, covered: readonly ManifestDocument[]) {
  const { zones, levels } = zonesAndLevels(covered);
  const coveredIds = new Set(truth.documents);
  const names = truth.documents.join(", ");
  const complete = covered.length === truth.documents.length;
  const kinds = [...new Set(covered.map((document) => document.kind))].sort();
  // Rule 7: the lengths of a schema without a title-block scale are not observable on it.
  const unscaled = complete && covered.length > 0 && covered.every((document) => document.kind === "schema"
    && document.scale === null && document.scales === undefined);
  for (const [index, line] of truth.lines.entries()) {
    check.countStatus("lines", line.validation?.status);
    const unit = scoredUnit(line.unit);
    if (line.validation?.status === "convention provisoire" && line.quantity !== null && unit !== null) {
      const quantity = line.quantity;
      for (const [answer, value] of line.validation.admits.entries()) {
        if (typeof value === "number" && value !== quantity && withinTolerance(unit, quantity, value)) {
          check.error(file, ["lines", index, "validation", "admits", answer], `${value} is within the ${line.unit} tolerance of the line's `
            + `quantity ${quantity}: the score cannot tell this other reading apart`);
        }
      }
    }
    if (line.zone !== null && complete && !zones.has(line.zone)) {
      check.error(file, ["lines", index, "zone"], `zone ${line.zone} is not a zone of ${names}`);
    }
    if (line.level !== null && complete && !levels.has(line.level)) {
      check.error(file, ["lines", index, "level"], `level ${line.level} is not a level of ${names}`);
    }
    if (unscaled && line.unit === "ml" && line.observable_on_plan) {
      check.error(file, ["lines", index, "observable_on_plan"], `${names} is a schema with no scale: its lengths are `
        + "not observable on the plan (rule 7, plan_cause no_scale)");
    }
    const claim = line.module_scope === "module" && truth.modules_on_plan != null && line.devis_modules !== undefined
      ? { modules: truth.modules_on_plan, devisModules: line.devis_modules }
      : null;
    for (const { source, segments } of lineSources(line, index)) {
      const document = checkSourceDocument(check, file, [...segments, "document"], truth, source.document);
      if (document?.raw_status === "failed") check.error(file, segments, `${source.document} failed to download: it is no source`);
      if (document?.file_type === "xlsx" && (source.sheet === null || source.row === null)) {
        check.error(file, segments, `${source.document} is a workbook: the source names its sheet and row`);
      }
      if (document?.file_type === "pdf" && (source.page ?? null) === null) {
        check.error(file, segments, `${source.document} is a PDF: the source names its page`);
      }
      if (document?.file_type === "pdf" && source.page != null) {
        check.citedPages.set(document.id, (check.citedPages.get(document.id) ?? new Set()).add(source.page));
      }
      if (document?.file_type === "pdf" && source.page != null && document.pages != null && source.page > document.pages) {
        check.error(file, [...segments, "page"],
          `page ${source.page} is beyond the ${document.pages} page${document.pages > 1 ? "s" : ""} of ${document.id}`);
      }
      if (document) checkRowBasis(check, file, segments, source, document);
      if (document && source.column != null) {
        if (document.columns === undefined) {
          check.error(file, [...segments, "column"], `${source.document} declares no columns in the manifest: `
            + "a source names a column by a header its document declares");
        } else if (!document.columns.includes(source.column)) {
          check.error(file, [...segments, "column"],
            `${source.column} is not a column ${source.document} declares (${document.columns.join(", ")})`);
        }
      }
      if (source.sheet !== null && source.row !== null) {
        const cell = `${source.document} / ${source.sheet} / row ${source.row}`;
        const uses = check.cells.get(cell) ?? [];
        uses.push({
          file, path: formatPath(segments), column: source.column ?? null,
          module: line.module_scope === "module", claim, kinds, documents: coveredIds,
        });
        check.cells.set(cell, uses);
      }
    }
  }
  const lot = check.summary.lots[truth.lot] ?? { lines: 0, observable: 0 };
  lot.lines += truth.lines.length;
  lot.observable += truth.lines.filter((line) => line.observable_on_plan).length;
  check.summary.lots[truth.lot] = lot;
  check.summary.truthLines += truth.lines.length;
}

async function checkTruthFile(check: DatasetCheck, file: string) {
  check.summary.truthFiles += 1;
  const json = await check.readJson(file);
  if (!json) {
    check.coverageComplete = false;
    return;
  }
  const rawDocuments = (json.value as { documents?: unknown } | null)?.documents;
  // Coverage stays known when the file is out of schema but still lists its documents.
  if (Array.isArray(rawDocuments)) {
    for (const id of rawDocuments) if (typeof id === "string") check.coverage.add(id);
  } else {
    check.coverageComplete = false;
  }
  const parsed = TruthFileSchema.safeParse(json.value);
  if (!parsed.success) {
    check.zodErrors(file, parsed.error);
    return;
  }
  check.truths.push({ file, truth: parsed.data });
  const covered = checkTruthDocuments(check, file, parsed.data);
  checkTruthLines(check, file, parsed.data, covered);
}

function sameCell(left: CellUse, right: CellUse) {
  return left.column === null || right.column === null || left.column === right.column;
}

function formatClaim(uses: readonly CellUse[]) {
  const claims = uses.map((use) => use.claim as NonNullable<CellUse["claim"]>);
  const [first] = claims;
  if (claims.every((claim) => claim.devisModules === first.devisModules)) {
    return `${claims.reduce((sum, claim) => sum + claim.modules, 0)}/${first.devisModules}`;
  }
  return `${Number(claims.reduce((sum, claim) => sum + claim.modules / claim.devisModules, 0).toFixed(4))} times`;
}

/**
 * Lot C: the plans (or the schemas) that cite one cell never claim more modules
 * than the devis counts. A file covering both kinds counts in both budgets.
 */
function checkModuleClaims(check: DatasetCheck, row: string, uses: readonly CellUse[]) {
  const views = new Map<string, CellUse[]>();
  for (const use of uses) {
    if (!use.module || use.claim === null) continue;
    for (const kind of use.kinds) views.set(kind, [...(views.get(kind) ?? []), use]);
  }
  const reported = new Set<CellUse>();
  for (const [view, viewUses] of views) {
    const columns = [...new Set(viewUses.map((use) => use.column).filter((column) => column !== null))];
    const buckets = columns.length === 0
      ? [{ column: null, uses: viewUses }]
      : columns.map((column) => ({ column, uses: viewUses.filter((use) => use.column === null || use.column === column) }));
    for (const bucket of buckets) {
      let total = 0;
      for (const [position, use] of bucket.uses.entries()) {
        const claim = use.claim as NonNullable<CellUse["claim"]>;
        total += claim.modules / claim.devisModules;
        if (total <= 1 + MODULE_CLAIM_EPSILON || reported.has(use)) continue;
        reported.add(use);
        const cell = bucket.column === null ? row : `${row}, column ${bucket.column}`;
        const claimed = bucket.uses.slice(0, position + 1);
        check.errors.push({
          file: use.file,
          path: use.path,
          message: `devis cell ${cell}: the ${view} files claim ${formatClaim(claimed)} of its modules `
            + `(${[...new Set(claimed.map((entry) => entry.file))].join(", ")}): more modules than the devis counts`,
        });
        break;
      }
    }
  }
}

function checkCells(check: DatasetCheck) {
  for (const [row, uses] of check.cells) {
    for (const [position, use] of uses.entries()) {
      // Two module lines on disjoint documents may share a cell only when both
      // allocate modules (checkModuleClaims then bounds them); otherwise it is a double count.
      const conflict = uses.slice(0, position).find((earlier) => sameCell(earlier, use) && !(earlier.module && use.module
        && earlier.claim !== null && use.claim !== null
        && earlier.file !== use.file && [...earlier.documents].every((id) => !use.documents.has(id))));
      if (conflict) {
        const cell = use.column === null ? row : `${row}, column ${use.column}`;
        const other = conflict.column === use.column ? "" : ` (${conflict.column === null ? "whole row" : `column ${conflict.column}`})`;
        check.errors.push({
          file: use.file,
          path: use.path,
          message: `devis cell ${cell} is already used by ${conflict.file}#${conflict.path}${other}: `
            + "a quantity is never split between plans nor counted twice",
        });
      }
    }
    checkModuleClaims(check, row, uses);
  }
}

function checkCoverage(check: DatasetCheck) {
  if (!check.coverageComplete) return;
  for (const { index, document } of check.documents.values()) {
    if (isTruthPlan(document) && !check.coverage.has(document.id)) {
      check.error("manifest.json", ["documents", index], `${document.id} is a ${document.role} ${document.kind} with no truth file`);
    }
  }
}

/** A measured noise compares two usable revisions of a devis of the lot its plans belong to. */
function checkNoiseRevisions(
  check: DatasetCheck,
  file: string,
  covered: readonly ManifestDocument[],
  revisions: ReadonlyArray<readonly [string, ManifestDocument | null]>,
) {
  const lots = [...new Set(covered.map((document) => document.lot))];
  if (lots.length > 1) check.error(file, ["documents"], `the noise plans span lots ${lots.join(", ")}: one lot per noise`);
  const [lot] = lots;
  for (const [field, document] of revisions) {
    if (document === null) continue;
    if (document.kind !== "devis") {
      check.error(file, [field], `${document.id} is a ${document.kind}: a noise compares two revisions of a devis`);
    } else if (document.raw_status === "failed") {
      check.error(file, [field], `${document.id} failed to download: it is no noise source`);
    }
    if (lots.length === 1 && document.lot !== lot) {
      check.error(file, [field], `${document.id} belongs to lot ${document.lot}, the noise plans to lot ${lot}`);
    }
  }
}

async function checkNoise(check: DatasetCheck, file: string) {
  const json = await check.readJson(file);
  if (!json) return;
  const parsed = NoiseFileSchema.safeParse(json.value);
  if (!parsed.success) {
    check.zodErrors(file, parsed.error);
    return;
  }
  const noise = parsed.data;
  check.summary.noise = noise.status;
  const baseline = noise.baseline_document === null ? null
    : check.reference(file, ["baseline_document"], noise.baseline_document);
  const comparison = noise.comparison_document === null ? null
    : check.reference(file, ["comparison_document"], noise.comparison_document);
  const covered = noise.documents.map((id, index) => check.reference(file, ["documents", index], id))
    .filter((document): document is ManifestDocument => document !== null);
  if (covered.length !== noise.documents.length) return;
  for (const [index, document] of covered.entries()) {
    if (document.kind !== "plan" && document.kind !== "schema") {
      check.error(file, ["documents", index],
        `${document.id} is a ${document.kind}: a noise covers the plans or schemas whose index stays the same`);
    }
  }
  if (noise.status === "measured") checkNoiseRevisions(check, file, covered, [["baseline_document", baseline], ["comparison_document", comparison]]);
  const { zones, levels } = zonesAndLevels(covered);
  for (const [index, key] of noise.keys.entries()) {
    if (key.zone !== null && !zones.has(key.zone)) check.error(file, ["keys", index, "zone"], `zone ${key.zone} is not a zone of the noise documents`);
    if (key.level !== null && !levels.has(key.level)) check.error(file, ["keys", index, "level"], `level ${key.level} is not a level of the noise documents`);
  }
}

function parseAnnotation(kind: "pages" | "groups", value: unknown) {
  if (kind === "pages") {
    const parsed = PageTruthFileSchema.safeParse(value);
    return parsed.success
      ? { success: true as const, document: parsed.data.document, pages: parsed.data.pages.map((entry) => entry.page), truth: parsed.data }
      : parsed;
  }
  const parsed = GroupTruthFileSchema.safeParse(value);
  return parsed.success
    ? { success: true as const, document: parsed.data.document, pages: parsed.data.groups.map((entry) => entry.page), groups: parsed.data }
    : parsed;
}

/**
 * truth/groups: known classes (those a provisional convention admits included, TI-748), a (page, group) once, a
 * calibration once per page within the document (TI-662).
 */
function checkGroupEntries(check: DatasetCheck, file: string, groups: GroupTruthFile, pageCount: number | null) {
  const seen = new Set<string>();
  const known = `a network code or ${OTHER_CLASSES.join(", ")}`;
  for (const [index, entry] of groups.groups.entries()) {
    if (!isVectorClass(entry.class)) {
      check.error(file, ["groups", index, "class"], `unknown class ${entry.class}: ${known}`);
    }
    check.countStatus("groups", entry.validation?.status);
    if (entry.validation?.status === "convention provisoire") {
      for (const [answer, value] of entry.validation.admits.entries()) {
        if (value === ABSTENTION || value === entry.class) continue;
        if (!isVectorClass(value)) {
          check.error(file, ["groups", index, "validation", "admits", answer], `unknown class ${value}: ${known}, or « ${ABSTENTION} »`);
        } else if (sameFamily(value, entry.class)) {
          check.error(file, ["groups", index, "validation", "admits", answer],
            `${value} is in the family of the group's class ${entry.class}: the score cannot tell this other reading apart`);
        }
      }
    }
    const identity = `${entry.page}\t${entry.group}`;
    if (seen.has(identity)) check.error(file, ["groups", index], `group ${entry.group} of page ${entry.page} is listed twice`);
    seen.add(identity);
  }
  const pages = new Set<number>();
  for (const [index, calibration] of (groups.calibrations ?? []).entries()) {
    if (pages.has(calibration.page)) check.error(file, ["calibrations", index, "page"], `page ${calibration.page} is calibrated twice`);
    pages.add(calibration.page);
    if (pageCount !== null && calibration.page > pageCount) {
      check.error(file, ["calibrations", index, "page"], `page ${calibration.page} is beyond the ${pageCount} pages of ${groups.document}`);
    }
  }
}

/** Two network classes of one family (HW-S and HW-R are HW), as the group score compares them. */
function sameFamily(left: string, right: string) {
  const isNetwork = (value: string): value is NetworkCode => (NETWORK_CODES as readonly string[]).includes(value);
  return isNetwork(left) && isNetwork(right) && (PARENT_NETWORK[left] ?? left) === (PARENT_NETWORK[right] ?? right);
}

const hasPdfPages = (document: ManifestDocument) => document.raw_status === "binary" && document.file_type === "pdf" && document.pages !== null;

// Annotation rules are versioned independently from today's automated proposal.
const pageTruthExclusions: Record<PageTruthFile["schema_version"], readonly TakeoffPageType[]> = {
  1: ["coupe", "facade", "toiture", "masse", "piece_ecrite"],
  2: ["facade", "toiture", "masse", "piece_ecrite"],
};

/** Page count, complete coverage and the `garder` rule of a page truth (TI-663). */
function checkPageTruth(check: DatasetCheck, file: string, document: ManifestDocument, truth: PageTruthFile) {
  if (!hasPdfPages(document)) {
    if (truth.pages.length || truth.page_count !== null) check.error(file, ["pages"], `${document.id} has no PDF pages: its page truth is empty, page_count null`);
    return;
  }
  const count = document.pages as number;
  if (truth.page_count !== count) check.error(file, ["page_count"], `${document.id} has ${count} page${count > 1 ? "s" : ""}: page_count is ${count}`);
  const listed = new Set(truth.pages.map((entry) => entry.page));
  for (let page = 1; page <= count; page += 1) {
    if (!listed.has(page)) check.error(file, ["pages"], `page ${page} is missing: a page truth lists every page of ${document.id}`);
  }
  const cited = check.coverage.has(document.id);
  for (const [index, entry] of truth.pages.entries()) {
    const keptType = !pageTruthExclusions[truth.schema_version].includes(entry.type);
    const keptPage = cited || (check.citedPages.get(document.id)?.has(entry.page) ?? false);
    const expected = keptType || keptPage || entry.statut === "ambigu";
    if (entry.garder === expected) continue;
    const reason = keptType ? `${entry.type} is a kept type` : keptPage ? `the page is covered by a quantity truth`
      : entry.statut === "ambigu" ? "an ambiguous page is kept" : `${entry.type} is an excluded type and the page is not cited`;
    check.error(file, ["pages", index, "garder"], `garder is ${expected}: ${reason}`);
  }
}

async function checkAnnotationFile(check: DatasetCheck, file: string, kind: "pages" | "groups") {
  const json = await check.readJson(file);
  if (!json) return;
  const parsed = parseAnnotation(kind, json.value);
  if (!parsed.success) {
    check.zodErrors(file, parsed.error);
    return;
  }
  const document = check.reference(file, ["document"], parsed.document);
  if ("groups" in parsed && parsed.groups) {
    if (path.posix.basename(file, ".json") !== parsed.document) {
      check.error(file, ["document"], "a group truth is named truth/groups/<document id>.json");
    }
    checkGroupEntries(check, file, parsed.groups, document?.pages ?? null);
  }
  if (kind === "pages") {
    if (path.posix.basename(file, ".json") !== parsed.document) {
      check.error(file, ["document"], "a page truth is named truth/pages/<document id>.json");
    }
    if (new Set(parsed.pages).size !== parsed.pages.length) check.error(file, ["pages"], "a page is listed twice");
    if (document && "truth" in parsed && parsed.truth) checkPageTruth(check, file, document, parsed.truth);
  }
  if (document?.pages == null) return;
  for (const [index, page] of parsed.pages.entries()) {
    if (page > document.pages) {
      check.error(file, [kind, index, "page"],
        `page ${page} is beyond the ${document.pages} page${document.pages > 1 ? "s" : ""} of ${document.id}`);
    }
  }
}

async function checkAnnotations(check: DatasetCheck, kind: "pages" | "groups") {
  const entries = (await check.listDirectory(`truth/${kind}`)) ?? [];
  if (kind === "pages") {
    const present = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
    for (const { document } of check.documents.values()) {
      if (hasPdfPages(document) && !present.has(`${document.id}.json`)) {
        check.error(`truth/pages/${document.id}.json`, [], `missing: every binary PDF has a page truth (${document.id})`);
      }
    }
  }
  for (const entry of entries) {
    const file = `truth/${kind}/${entry.name}`;
    if (!entry.isFile() || !TRUTH_FILE_NAME.test(entry.name)) {
      check.error(file, [], "unexpected entry: annotation files are <document id>.json");
      continue;
    }
    check.summary[kind === "pages" ? "pageFiles" : "groupFiles"] += 1;
    await checkAnnotationFile(check, file, kind);
  }
}

/**
 * truth/measured (TI-662): a file per measured plan, named after it. The plan is one the bench reads (a binary PDF)
 * and its truth is the truth of that plan alone; the lines are the lengths the scorer scores on it, each of them
 * once: a key the scorer leaves out of score, or does not have, would never be judged, and a scored length left
 * out would make the judgment one of the keys someone chose to measure.
 */
async function checkMeasured(check: DatasetCheck) {
  const entries = (await check.listDirectory("truth/measured")) ?? [];
  if (entries.length === 0 && check.reserveV2.size === 0) return;
  const missingReserveMeasurement = new Set(check.reserveV2);
  // Scopes as the scorer builds them, from the truths whose documents the manifest holds.
  const scopes = buildScoreScopes(check.truths.filter(({ truth }) => truth.documents.every((id) => check.documents.has(id))),
    [...check.documents.values()].map(({ document }) => document));
  for (const entry of entries) {
    const file = `truth/measured/${entry.name}`;
    if (!entry.isFile() || !TRUTH_FILE_NAME.test(entry.name)) {
      check.error(file, [], "unexpected entry: measurement files are <document id>.json");
      continue;
    }
    check.summary.measuredFiles += 1;
    const json = await check.readJson(file);
    if (!json) continue;
    const parsed = MeasuredTruthFileSchema.safeParse(json.value);
    if (!parsed.success) {
      check.zodErrors(file, parsed.error);
      continue;
    }
    const id = parsed.data.document;
    const document = check.reference(file, ["document"], id);
    if (!document) continue;
    if (path.posix.basename(file, ".json") !== id) check.error(file, ["document"], "a measurement is named truth/measured/<document id>.json");
    const scope = scopes.find((entry) => entry.documents.some((covered) => covered.id === id));
    if (!scope) {
      // A truth that names the plan but is out of schema has its own errors: the measurement adds none.
      if (!check.coverage.has(id)) check.error(file, ["document"], `no quantity truth covers ${id}: nothing to compare its measurement with`);
      continue;
    }
    if (document.raw_status !== "binary" || document.file_type !== "pdf") {
      check.error(file, ["document"], `${id} has no verified binary PDF: the bench never reads it, so its measurement would judge nothing`);
      continue;
    }
    if (scope.documents.length > 1) {
      check.error(file, ["document"], `the truth of ${id} covers several plans (${scope.documents.map((covered) => covered.id).join(", ")}): `
        + "a measurement is judged on the truth of one plan only");
      continue;
    }
    const lengths = new Map(scopeLengthKeys(scope).map((key) => [measuredKey(key.label), key]));
    const given = new Set<string>();
    for (const [index, line] of parsed.data.lines.entries()) {
      const key = lengths.get(measuredKey(line));
      given.add(measuredKey(line));
      if (!key) {
        check.error(file, ["lines", index], `not a length of the truth of ${id}: zone, level, network, material and dn are those of a truth line in ml`);
      } else if (key.out_of_score !== null) {
        check.error(file, ["lines", index], `out of score (${key.out_of_score}) in the truth of ${id}: the bench never judges this length`);
      } else if (line.length_m !== null) {
        missingReserveMeasurement.delete(id);
      }
    }
    for (const [identity, key] of lengths) {
      if (key.out_of_score !== null || given.has(identity)) continue;
      const { zone, level, network, material, dn } = key.label;
      check.error(file, ["lines"], `no line for the scored length ${[zone, level, network, material, dn].filter((part) => part !== null).join(" / ")}: `
        + "one line per scored length of the plan, with length_m null when it cannot be followed on the plan");
    }
  }
  for (const id of missingReserveMeasurement) {
    check.error(`truth/measured/${id}.json`, [], "a reserve v2 PDF requires a reference length measured on the drawing");
  }
}

/** truth/tubes, truth/objects: what is placed on a plan's stored PDF, named after it (takeoff:bench:tubes, takeoff:bench:objects). */
async function checkPlaced(check: DatasetCheck, things: "tubes" | "objects") {
  const [folder, one] = [`truth/${things}`, things.slice(0, -1)];
  for (const entry of (await check.listDirectory(folder)) ?? []) {
    const file = `${folder}/${entry.name}`;
    if (!entry.isFile() || !TRUTH_FILE_NAME.test(entry.name)) {
      check.error(file, [], `unexpected entry: ${one} references are <document id>.json`);
      continue;
    }
    const json = await check.readJson(file);
    if (!json) continue;
    const parsed = things === "tubes" ? TubeTruthFileSchema.safeParse(json.value) : ObjectTruthFileSchema.safeParse(json.value);
    if (!parsed.success) {
      check.zodErrors(file, parsed.error);
      continue;
    }
    const { document: id, sha256, page } = parsed.data;
    const document = check.reference(file, ["document"], id);
    if (path.posix.basename(file, ".json") !== id) check.error(file, ["document"], `a reference is named ${folder}/<document id>.json`);
    if (!document) continue;
    if (document.sha256 !== sha256) check.error(file, ["sha256"], `not the PDF of ${id} in the manifest: its ${things} are placed on another file`);
    if (document.pages !== null && page > document.pages) check.error(file, ["page"], `page ${page} is beyond the ${document.pages} pages of ${id}`);
  }
}

async function checkTruthDirectory(check: DatasetCheck) {
  const entries = await check.listDirectory("truth");
  if (!entries) {
    check.error("truth", [], "missing truth directory");
    check.coverageComplete = false;
    return;
  }
  for (const entry of entries) {
    const file = `truth/${entry.name}`;
    if (entry.isDirectory() && (entry.name === "pages" || entry.name === "groups" || entry.name === "measured" || entry.name === "tubes" || entry.name === "objects")) continue;
    if (!entry.isFile() || !TRUTH_FILE_NAME.test(entry.name)) {
      check.error(file, [], "unexpected entry: truth files are <lowercase anonymous name>.json");
      continue;
    }
    if (entry.name === "noise.json") await checkNoise(check, file);
    else await checkTruthFile(check, file);
  }
  if (!entries.some((entry) => entry.name === "noise.json")) {
    check.error("truth/noise.json", [], "missing: record the noise result, or status not_measured with its reason "
      + "when it cannot be measured (TI-659 section 9)");
  }
  await checkAnnotations(check, "pages");
  await checkAnnotations(check, "groups");
  await checkMeasured(check);
  await checkPlaced(check, "tubes");
  await checkPlaced(check, "objects");
}

/**
 * A group truth kept out of the dataset (TI-704, `takeoff:bench --group-truth <dir>`): each `<document id>.json` of
 * the directory is checked as truth/groups is, against the manifest's documents. Other files (a README) are no truth
 * file. `files`: the names of the truth files, sorted.
 */
export async function checkGroupTruthFiles(directory: string, documents: readonly ManifestDocument[]): Promise<BenchCheckResult & { files: string[] }> {
  const check = new DatasetCheck(path.resolve(directory));
  documents.forEach((document, index) => {
    check.knownIds.add(document.id);
    if (!check.documents.has(document.id)) check.documents.set(document.id, { index, document });
  });
  const entries = await check.listDirectory(".");
  if (entries === null) check.error(".", [], "missing directory");
  const files: string[] = [];
  for (const entry of entries ?? []) {
    if (!entry.name.endsWith(".json")) continue;
    if (!entry.isFile() || !TRUTH_FILE_NAME.test(entry.name)) {
      check.error(entry.name, [], "unexpected entry: group truth files are <document id>.json");
      continue;
    }
    files.push(entry.name);
    check.summary.groupFiles += 1;
    await checkAnnotationFile(check, entry.name, "groups");
  }
  return { ok: check.errors.length === 0, errors: check.errors, summary: check.summary, files };
}

export async function checkTakeoffBenchDataset(datasetRoot: string): Promise<BenchCheckResult> {
  const check = new DatasetCheck(path.resolve(datasetRoot));
  if (await checkManifest(check)) {
    await checkRawDirectory(check);
    await checkTruthDirectory(check);
    checkCells(check);
    checkCoverage(check);
  }
  check.summary.truthWithoutBinary = [...check.truthWithoutBinary].sort();
  return { ok: check.errors.length === 0, errors: check.errors, summary: check.summary };
}
