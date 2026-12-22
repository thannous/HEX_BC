import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { TubeTruthFileSchema } from "@/lib/takeoff/bench/schemas";
import { scoreTubes, type Tube, type TubeScore } from "@/lib/takeoff/bench/tube-score";
import { inspectTakeoffPdfBytes } from "@/lib/takeoff/pdf-validation";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { byText } from "@/lib/text/compare";
import { extractVectorPage, VectorExtractionError } from "@/lib/takeoff/vectors/extraction";
import { readVectorPage, type VectorPageReading } from "@/lib/takeoff/vectors/pipeline";

// One sheet of takeoff:bench:tubes: raw/<id>.pdf read as the product reads it (extraction, then readVectorPage, no
// model), at the scale of its reference, and scored against truth/tubes/<id>.json. The dataset is private and needs
// nothing else: no manifest, no other truth.

/** The product stops a page after 15 s; the bench judges the reading, not its speed, and may share a busy machine. */
const EXTRACTION_TIMEOUT_MS = 300_000;

export type TubeSheet = TubeScore & {
  id: string;
  /** SHA-256 of the reference: two runs compare only on the same one. */
  reference: string;
  mode: VectorPageReading["mode"] | null;
  /** Why the extraction gave nothing: every tube of the sheet is then unread, as in the product, and no run compares with it. */
  failure: string | null;
  seconds: number;
};

const truthPath = (root: string, id: string) => path.join(root, "truth", "tubes", `${id}.json`);

/** The sheets of a dataset, by the names of their references. */
export async function tubeSheetIds(root: string) {
  const entries = await readdir(path.join(root, "truth", "tubes")).catch(() => {
    throw new Error(`${root} has no truth/tubes directory.`);
  });
  const ids = entries.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length)).sort(byText);
  if (ids.length === 0) throw new Error(`${root}/truth/tubes has no reference.`);
  return ids;
}

export async function loadTubeTruth(root: string, id: string) {
  const bytes = await readFile(truthPath(root, id));
  const parsed = TubeTruthFileSchema.safeParse(JSON.parse(bytes.toString("utf8")));
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new Error(`truth/tubes/${id}.json#${issue.path.join(".")}: ${issue.message}`);
  }
  if (parsed.data.document !== id) throw new Error(`truth/tubes/${id}.json is the reference of ${parsed.data.document}.`);
  return { truth: parsed.data, sha256: sha256Hex(bytes) };
}

/** What the reading says of the page's tubes, or why the page could not be read. */
async function readTubes(pdf: Uint8Array, page: number, denominator: number): Promise<{ tubes: Tube[]; mode: TubeSheet["mode"]; failure: string | null }> {
  try {
    const extraction = await extractVectorPage(pdf, page, { timeoutMs: EXTRACTION_TIMEOUT_MS });
    const { mode, networks } = readVectorPage(extraction, { calibration: { page, denominator, source: "user" } });
    return { tubes: (networks?.runs ?? []).map((run) => ({ ...run, review: run.network === null || run.reviewExtent === true })), mode, failure: null };
  } catch (error) {
    if (!(error instanceof VectorExtractionError)) throw error;
    return { tubes: [], mode: null, failure: error.message };
  }
}

/** A page the PDF does not have is an error of the reference, not a page the reader fails on. */
async function assertPage(pdf: Uint8Array, page: number, id: string) {
  const inspection = await inspectTakeoffPdfBytes(new Uint8Array(pdf).buffer);
  if (!inspection.valid || page <= inspection.pageCount) return;
  throw new Error(`truth/tubes/${id}.json#page: page ${page} is beyond the ${inspection.pageCount} page${inspection.pageCount > 1 ? "s" : ""} of raw/${id}.pdf.`);
}

export async function readTubeSheet(root: string, id: string): Promise<TubeSheet> {
  const startedAt = performance.now();
  const { truth, sha256 } = await loadTubeTruth(root, id);
  const pdf = await readFile(path.join(root, "raw", `${id}.pdf`));
  if (sha256Hex(pdf) !== truth.sha256) throw new Error(`raw/${id}.pdf is not the file its reference was placed on (SHA-256).`);
  const denominator = Number(truth.scale.slice("1/".length));
  const { tubes, mode, failure } = await readTubes(pdf, truth.page, denominator);
  if (failure !== null && truth.page > 1) await assertPage(pdf, truth.page, id);
  const score = scoreTubes({
    truth: truth.tubes.flatMap(({ network, dn, points }) => points.slice(1).map(([x1, y1], index) => {
      const [x0, y0] = points[index];
      return { network, dn, segment: { x0, y0, x1, y1 } };
    })),
    read: tubes,
    denominator, tolerance: truth.tolerance_pt, sameNetworks: truth.same_networks, zone: truth.zone,
  });
  return { id, reference: sha256, mode, failure, seconds: Math.round((performance.now() - startedAt) / 100) / 10, ...score };
}
