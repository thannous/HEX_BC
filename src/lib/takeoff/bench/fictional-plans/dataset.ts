import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { PDFDocument } from "pdf-lib";

import { fictionalCases, type FictionalCase } from "@/lib/takeoff/bench/fictional-plans/cases";
import { axisLength, type Pipe, type TruthKey } from "@/lib/takeoff/bench/fictional-plans/model";
import { renderSheetPdf } from "@/lib/takeoff/bench/fictional-plans/sheet";
import { OVERVIEW_DETAIL_PLANS, buildOverviewDetailPdf, type OverviewDetailSheet } from "@/lib/takeoff/bench/fictional-plans/overview-detail";

// The fictional plumbing set in the format of the takeoff bench (TI-747): manifest.json, raw/<id>.pdf,
// truth/<id>.json, truth/measured/<id>.json, truth/pages/<id>.json and truth/noise.json, accepted by
// takeoff:bench:check, plus generator.json, which says what each sheet isolates, what it draws outside the truth, and
// which files the set holds (the writer only ever deletes those).
// The reference length of a key is the sum of its axis segments in plan, in metres, taken from the model before the
// PDF is drawn: the truth of a sheet is built first, its PDF second. One seed gives the same bytes every time.

export const FICTIONAL_PLANS_VERSION = 1;
/** The seed of the development set kept in the repository. A held-out draw takes another one, kept out of it. */
export const FICTIONAL_PLANS_SEED = 747;
/** Where the development set lives, from the root of the repository. */
export const FICTIONAL_PLANS_DIRECTORY = "docs/test-fixtures/takeoff-fictional-plans";
export const FICTIONAL_PLANS_CONTROL_FILE = "generator.json";

const DATE = "2026-12-01";
const LOT = "d";
/** The sheets are d-plan-71 and up: the numbers under 70 are left to other sets of the bench. */
const FIRST_DOCUMENT = 71;
const REFERENCE = "Somme des segments d’axe en plan, en mètres, calculée par le générateur avant le rendu du PDF, au millimètre : ni chute verticale, ni surlongueur, ni arrondi par tronçon.";
const SOURCE = "Générateur de plans fictifs MergeOne";
const OVERVIEW_DETAIL_DIRECTORY = "ti-699-ensemble-detail";

export type FictionalLength = {
  network: TruthKey["network"];
  material: TruthKey["material"];
  /** As the truth writes it: « DN 22 ». */
  dn: string;
  length_m: number;
  /** How the pipe is drawn, in which view, and the colour of its strokes: what a second reading needs to find it. */
  style: Pipe["style"];
  view: string;
  color: string;
};

export type FictionalControlCase = {
  document: string;
  case: string;
  title: string;
  isolates: string;
  level: string;
  views: Array<{ name: string; scale: string; frame_mm: readonly [number, number, number, number] }>;
  lengths: FictionalLength[];
  /** Pipes the sheet draws that are no line of the truth, with what the reading should do with them. */
  outside_truth: Array<{ label: string; length_m: number; color: string; expected: string }>;
  /** What the sheet draws that is no pipe (grid axes, background, air duct), by stroke colour: never a network. */
  decoys: Array<{ name: string; colors: string[] }>;
  /** Air ducts (lot 1): measured at the axis as evidence only, never a key of the truth; absent from a sheet without one. */
  ducts?: FictionalDuct[];
};

/** An air duct of a sheet: its network, its section as printed, its axis length from the model, how it is drawn. */
export type FictionalDuct = { label: string; network: string; section: string; length_m: number; style: Pipe["style"]; view: string; color: string };

export type FictionalControl = {
  generator: "fictional-plans"; version: number; seed: number; reference: string; cases: FictionalControlCase[];
  /** Fixed cross-plan witness of the development set, outside the bench manifest and truth. */
  overview_detail?: { sheets: Record<OverviewDetailSheet, string>; truth: string };
  /** Every file of the set but this one, relative to its directory: what a later write may replace or remove. */
  files: string[];
};

export type FictionalPlans = { control: FictionalControl; files: Array<{ path: string; bytes: Uint8Array }> };

const millimetres = (metres: number) => Math.round(metres * 1000) / 1000;

function json(value: unknown) {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
}

/** The lengths of a sheet, one per truth key, in the order the sheet draws them. */
function lengthsOf(entry: FictionalCase): FictionalLength[] {
  const lengths = new Map<string, FictionalLength>();
  for (const pipe of entry.pipes) {
    if (pipe.key === null) continue;
    const identity = JSON.stringify([pipe.key.network, pipe.key.material, pipe.key.dn]);
    if (lengths.has(identity)) throw new Error(`${entry.slug} draws ${identity} twice: one pipe per truth key.`);
    lengths.set(identity, { network: pipe.key.network, material: pipe.key.material, dn: `DN ${pipe.key.dn}`, length_m: millimetres(axisLength(pipe.runs)),
      style: pipe.style, view: pipe.view, color: pipe.color });
  }
  return [...lengths.values()];
}

function ductsOf(entry: FictionalCase): { ducts?: FictionalDuct[] } {
  const ducts = entry.pipes.flatMap((pipe): FictionalDuct[] => (pipe.duct ? [{ label: pipe.label, network: pipe.duct.network, section: pipe.duct.section,
    length_m: millimetres(axisLength(pipe.runs)), style: pipe.style, view: pipe.view, color: pipe.color }] : []));
  return ducts.length ? { ducts } : {};
}

function truthFiles(id: string, entry: FictionalCase, lengths: readonly FictionalLength[]) {
  const key = (length: FictionalLength) => ({ zone: null, level: entry.level, network: length.network, material: length.material, dn: length.dn });
  return [
    { path: `truth/${id}.json`, bytes: json({
      schema_version: 1, lot: LOT, scope: "document", documents: [id], source_document: id, rules: REFERENCE,
      notes: `Plan fictif « ${entry.title} ». ${entry.isolates}`,
      lines: lengths.map((length) => ({
        kind: "network", ...key(length), organ: null, room: null, unit: "ml", quantity: length.length_m,
        source: { document: id, sheet: null, row: null, page: 1, text: `Axe dessiné ${length.network} ${length.material} ${length.dn}, vue « ${length.view} »` },
        observable_on_plan: true,
      })),
    }) },
    { path: `truth/measured/${id}.json`, bytes: json({
      schema_version: 1, document: id, method: REFERENCE, measured_by: SOURCE, measured_on: DATE,
      lines: lengths.map((length) => ({ ...key(length), length_m: length.length_m })),
    }) },
    { path: `truth/pages/${id}.json`, bytes: json({
      schema_version: 1, document: id, page_count: 1, labeled_at: DATE,
      pages: [{ page: 1, type: "reseau", niveau: entry.level, zone: null, garder: true, statut: "validé", labeled_by: SOURCE }],
    }) },
  ];
}

/** The whole set for a seed: every file with its bytes, and the control file's content. */
export async function buildFictionalPlans(seed: number = FICTIONAL_PLANS_SEED): Promise<FictionalPlans> {
  if (!Number.isInteger(seed) || seed < 0 || seed > 1_000_000) throw new Error("The seed is a whole number from 0 to 1 000 000.");
  const files: FictionalPlans["files"] = [];
  const documents: unknown[] = [];
  const cases: FictionalControlCase[] = [];
  for (const [index, entry] of fictionalCases(seed).entries()) {
    const id = `${LOT}-plan-${String(FIRST_DOCUMENT + index).padStart(2, "0")}`;
    // The truth first, from the model alone.
    const lengths = lengthsOf(entry);
    files.push(...truthFiles(id, entry, lengths));
    const scales = entry.views.map((view) => `1/${view.scale}`);
    cases.push({
      document: id, case: entry.slug, title: entry.title, isolates: entry.isolates, level: entry.level,
      views: entry.views.map((view, position) => ({ name: view.name, scale: scales[position], frame_mm: view.frame })),
      lengths,
      outside_truth: entry.pipes.filter((pipe) => pipe.key === null && !pipe.duct)
        .map((pipe) => ({ label: pipe.label, length_m: millimetres(axisLength(pipe.runs)), color: pipe.color, expected: pipe.expected ?? "non mesuré" })),
      decoys: entry.decoys ?? [],
      ...ductsOf(entry),
    });
    // Then the drawing, read back once to say what the manifest says of it.
    let layers = 0;
    const bytes = await renderSheetPdf({ title: `Plan fictif · ${entry.title}`, subject: entry.isolates, draw: (sheet) => {
      entry.draw(sheet);
      layers = sheet.layers.length;
    } });
    const pages = (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount();
    files.push({ path: `raw/${id}.pdf`, bytes });
    documents.push({
      id, lot: LOT, kind: "plan", drive_id: `fictional-plans:${entry.slug}`, original_title: `Plan fictif · ${entry.title}`,
      project: "Jeu fictif de plomberie à vérité calculée (TI-747)", file_type: "pdf", file_size: bytes.length, modified_time: `${DATE}T00:00:00Z`,
      raw_status: "binary", raw_path: `raw/${id}.pdf`, sha256: createHash("sha256").update(bytes).digest("hex"),
      structure_check: { status: "passed", method: "pdf-lib : PDF relu après sa génération, nombre de pages", detail: null },
      pages, format: "A3", scale: scales.length === 1 ? scales[0] : null, ...(scales.length > 1 ? { scales } : {}), index: "A", vector: true, ocg_count: layers,
      level: entry.level, zone: null, role: "truth", duplicate_of: null, notes: entry.isolates,
    });
  }
  files.push({ path: "truth/noise.json", bytes: json({
    schema_version: 1, status: "not_measured", reason: "Jeu fictif : la vérité sort du générateur, aucun devis n’a deux révisions à comparer.",
    baseline_document: null, comparison_document: null, documents: [], plan_index_same: null, rules: REFERENCE, keys: [],
  }) });
  files.push({ path: "manifest.json", bytes: json({
    schema_version: 1,
    notes: `Jeu de développement de plans de plomberie fictifs (TI-747), écrit par le générateur du dépôt (version ${FICTIONAL_PLANS_VERSION}, graine ${seed}). ${REFERENCE}`,
    documents,
  }) });
  const overviewDetail = seed === FICTIONAL_PLANS_SEED ? {
    sheets: {
      overview: `${OVERVIEW_DETAIL_DIRECTORY}/${OVERVIEW_DETAIL_PLANS.sheets.overview.fileName}`,
      detail: `${OVERVIEW_DETAIL_DIRECTORY}/${OVERVIEW_DETAIL_PLANS.sheets.detail.fileName}`,
    },
    truth: `${OVERVIEW_DETAIL_DIRECTORY}/truth.json`,
  } : undefined;
  if (overviewDetail) {
    files.push(
      { path: overviewDetail.sheets.overview, bytes: await buildOverviewDetailPdf("overview") },
      { path: overviewDetail.sheets.detail, bytes: await buildOverviewDetailPdf("detail") },
      { path: overviewDetail.truth, bytes: json(OVERVIEW_DETAIL_PLANS) },
    );
  }
  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const control: FictionalControl = { generator: "fictional-plans", version: FICTIONAL_PLANS_VERSION, seed, reference: REFERENCE, cases,
    ...(overviewDetail ? { overview_detail: overviewDetail } : {}),
    files: files.map((file) => file.path) };
  files.push({ path: FICTIONAL_PLANS_CONTROL_FILE, bytes: json(control) });
  return { control, files: files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)) };
}

/** The files of a directory, as paths relative to it, sorted; hidden entries (« .DS_Store ») are left out. */
export async function listFiles(root: string, directory = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const relative = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await listFiles(root, relative));
    else files.push(relative);
  }
  return files.sort();
}

/** The files a set of this generator says it wrote, or null when `root` holds no such set. */
async function previousSetFiles(root: string) {
  const marker = await readFile(path.join(root, FICTIONAL_PLANS_CONTROL_FILE), "utf8").catch(() => null);
  if (marker === null) return null;
  let previous: { generator?: unknown; files?: unknown };
  try {
    previous = JSON.parse(marker) as typeof previous;
  } catch {
    return null;
  }
  if (previous.generator !== "fictional-plans" || !Array.isArray(previous.files) || !previous.files.every((file) => typeof file === "string")) return null;
  return new Set<string>([...previous.files as string[], FICTIONAL_PLANS_CONTROL_FILE]);
}

/**
 * Writes the set into a directory that is empty, absent, or holds a set of this generator and nothing else. That
 * set's files are replaced, and those the new set no longer has are removed. A directory holding any file the
 * previous set does not list (hidden entries aside) is refused, and nothing is written nor deleted in it.
 */
export async function writeFictionalPlans(root: string, seed: number = FICTIONAL_PLANS_SEED) {
  const existing = await listFiles(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  if (existing.length > 0) {
    const owned = await previousSetFiles(root);
    if (owned === null) throw new Error(`${root} is not empty and holds no fictional set: choose another directory.`);
    const foreign = existing.filter((file) => !owned.has(file));
    if (foreign.length > 0) {
      throw new Error(`${root} holds files its fictional set did not write (${foreign.slice(0, 5).join(", ")}${foreign.length > 5 ? ", …" : ""}): `
        + "move them, or choose another directory.");
    }
  }
  const plans = await buildFictionalPlans(seed);
  const written = new Set(plans.files.map((file) => file.path));
  for (const file of existing) if (!written.has(file)) await rm(path.join(root, file));
  for (const file of plans.files) {
    await mkdir(path.dirname(path.join(root, file.path)), { recursive: true });
    await writeFile(path.join(root, file.path), file.bytes);
  }
  return plans;
}
