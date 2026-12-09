import { createHash } from "node:crypto";
import { boxContains } from "../../vectors/geometry";
import { extractVectorPage } from "../../vectors/extraction";
import { FICTION_TARGETS, fictionalSheets } from "./fiction";
import { combineReaders } from "./fusion";
import { readDeterministic } from "./propose";
import { replayTiles, tileLayout } from "./replay";
import { aggregateSpatial, compareReaders, quantityScore } from "./report";
import { MATCH_RADIUS, metrics, negativeZone, samePageInRadius, scorePage } from "./score";
import { indexSymbolPage } from "./symbols";
import type { JudgedPin, PageFrame, Pin, Poste } from "./types";

const readerExamples = {
  label: 0,
  cluster: 0,
  example1: 1,
  example2: 2,
  "pipe-unseeded": 0,
  pipe: 2,
  "label+example": 2,
  "label+pipe": 2,
  "all-deterministic": 2,
  "tile-replay": 0,
  "fusion-with-replay": 2,
} as const;
export type Method = keyof typeof readerExamples;
export const METHODS = Object.keys(readerExamples) as Method[];

function typePins(pins: Pin[], targets: readonly Poste[]): JudgedPin[] {
  return pins.map((pin) => {
    const compatible = targets.filter((target) => target.organ === pin.organ);
    // The fictional list has unique families. The historical reader supplies
    // only a family, so it must abstain when that evidence leaves several postes.
    const poste = compatible.length === 1 ? compatible[0] : null;
    return { ...pin, poste: poste?.id ?? null, dn: poste?.requiresDn ? pin.dn : null };
  });
}

function syntheticRecordings(page: PageFrame, points: Awaited<ReturnType<typeof fictionalSheets>>[number]["replay"], truncated?: number) {
  const source = { sheet: page.sheet, generation: page.generation, page: page.page };
  return tileLayout(page).map(({ id, crop }) => {
    if (id === truncated) return { id, source, status: "truncated" };
    return {
      id, source, status: "complete",
      pins: points.flatMap(([x, y, poste, dn]) => {
        const box = { x0: x - 2, y0: y - 2, x1: x + 2, y1: y + 2 };
        if (!boxContains(crop, { x: box.x0, y: box.y0 }) || !boxContains(crop, { x: box.x1, y: box.y1 })) return [];
        return [{
          poste, dn,
          x0: (box.x0 - crop.x0) / (crop.x1 - crop.x0),
          y0: (box.y0 - crop.y0) / (crop.y1 - crop.y0),
          x1: (box.x1 - crop.x0) / (crop.x1 - crop.x0),
          y1: (box.y1 - crop.y0) / (crop.y1 - crop.y0),
        }];
      }),
    };
  });
}

const KNOWN_FAMILIES = new Set<string>(FICTION_TARGETS.map(({ organ }) => organ));
// A mark of a family outside the list is scored on the unattributed row.
const familyOf = (pin: JudgedPin) => pin.organ !== null && KNOWN_FAMILIES.has(pin.organ) ? pin.organ : null;

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
async function measurePage(fixture: Awaited<ReturnType<typeof fictionalSheets>>[number], methods: Method[]) {
  const extraction = await extractVectorPage(fixture.bytes, fixture.page);
  const symbolExtraction = fixture.support === "vector"
    ? await extractVectorPage(fixture.bytes, fixture.page, { includeFilledSymbols: true })
    : extraction;
  const { width, height, page } = extraction;
  if (width !== fixture.size.width || height !== fixture.size.height || page !== fixture.page) {
    throw new Error("Fictional page metadata and extracted page differ");
  }
  const generation = sha256(fixture.bytes);
  const frame = { width, height, sheet: fixture.id, page, generation };
  const input = { id: fixture.id, generation, extraction, symbolExtraction };
  const index = indexSymbolPage(symbolExtraction);
  const examples = fixture.examples.map((example) => ({ organ: example.organ, paths: index.inside(example.box) }));
  const vector = fixture.support === "vector" ? readDeterministic({ ...input, examples }) : null;
  const { questions: doubted = {}, ...readers } = vector ?? {};
  const pinsByMethod = { ...readers, "pipe-unseeded": vector ? readDeterministic({ ...input, examples: [] }).pipe : [] };
  const recordings = syntheticRecordings(frame, fixture.replay, fixture.truncateTile);
  const replay = replayTiles(frame, FICTION_TARGETS, recordings);
  const truth = fixture.truth.map((pin) => ({ ...pin, sheet: fixture.id, generation, page, method: "truth", evidence: [] }));
  const zones = Object.entries(fixture.negativeZones).map(([name, bounds]) => negativeZone(name, bounds));
  const results = methods.map((method) => {
    const readsReplay = method === "tile-replay" || method === "fusion-with-replay";
    const pins =
      method === "tile-replay" ? replay.pins :
      method === "fusion-with-replay" ? combineReaders(typePins(vector?.["all-deterministic"] ?? [], FICTION_TARGETS),
        vector ? replay.pins.filter(vector.onInstallation) : replay.pins) :
      typePins(pinsByMethod[method] ?? [], FICTION_TARGETS);
    const exampleCount = readerExamples[method];
    // Both the reader and the accounting use the first one or two examples per family.
    const supplied = exampleCount === 0 ? [] : fixture.examples.filter((example, i) =>
      fixture.examples.slice(0, i).filter((previous) => previous.organ === example.organ).length < exampleCount,
    );
    const status = readsReplay ? replay.status : vector ? "complete" : "unsupported-raster";
    // The copies the matcher doubted that the method does not count: asked of the member, never counted.
    const questions = (method === "fusion-with-replay" ? (doubted["all-deterministic"] ?? []).filter((question) =>
      !pins.some((pin) => pin.organ === question.organ && samePageInRadius(pin, question, MATCH_RADIUS)))
      : doubted[method] ?? []).map((question) => ({
      ...question, onTruth: truth.some((reference) => reference.organ === question.organ && samePageInRadius(question, reference, MATCH_RADIUS)),
    }));
    return {
      method, status, tiles: readsReplay ? replay.tiles : null, pins, questions,
      suppliedExamples: supplied,
      score: status === "partial" ? null : scorePage(pins, truth, supplied.map((example) => example.truthIndex), zones, familyOf),
    };
  });
  return {
    frame, dossier: fixture.dossier, support: fixture.support, rotation: fixture.rotation, userUnit: fixture.userUnit,
    density: truth.length === 0 ? "empty" : truth.length >= 8 ? "dense" : "sparse",
    truth, negativeZones: fixture.negativeZones, results,
    annotationsSha256: sha256(JSON.stringify([truth, fixture.examples, fixture.negativeZones, recordings])),
  };
}

type MeasuredPage = Awaited<ReturnType<typeof measurePage>>;
type MethodResult = MeasuredPage["results"][number];
type EvaluatedPage = { page: MeasuredPage; result: MethodResult & { score: NonNullable<MethodResult["score"]> } };

function spatialByFamily(pages: EvaluatedPage[]) {
  const unattributed: JudgedPin[] = [];
  const indeterminateFamilies = new Set<string>();
  for (const { page, result } of pages) {
    for (const pin of result.score.possiblyUnmatched) {
      if (familyOf(pin) !== null) continue;
      unattributed.push(pin);
      const nearbyFamilies = page.truth
        .filter((reference) => samePageInRadius(pin, reference, MATCH_RADIUS))
        .map((reference) => reference.organ)
        .filter((organ): organ is NonNullable<typeof organ> => organ !== null);
      // A false positive without a nearby reference has no family evidence.
      for (const family of nearbyFamilies.length ? nearbyFamilies : KNOWN_FAMILIES) {
        indeterminateFamilies.add(family);
      }
    }
  }
  const drawing = ({ result }: EvaluatedPage, family: string | null) =>
    result.score.drawingByFamily.find((entry) => entry.family === family) ?? { tp: 0, fp: 0 };
  const byFamily = FICTION_TARGETS.map(({ id, organ }) => {
    const scores = pages.map((evaluated) => {
      const { page, result } = evaluated;
      const familyTruth = page.truth.filter((pin) => pin.organ === organ);
      const { tp: drawingTp, fp: drawingFp } = drawing(evaluated, organ);
      const postePairs = result.score.forcedPairs.filter(([i, j]) =>
        page.truth[j].organ === organ && result.pins[i].poste === page.truth[j].poste,
      );
      const dnPairs = postePairs.filter(([i, j]) => page.truth[j].dn !== null && result.pins[i].dn === page.truth[j].dn);
      const predicted = result.pins.filter((pin) => pin.organ === organ);
      return {
        drawing: metrics(drawingTp, drawingTp + drawingFp, familyTruth.length),
        poste: metrics(postePairs.length, predicted.filter((pin) => pin.poste !== null).length, familyTruth.length),
        dn: metrics(dnPairs.length, predicted.filter((pin) => pin.dn !== null).length, familyTruth.filter((pin) => pin.dn !== null).length),
      };
    });
    const spatial = aggregateSpatial(scores);
    if (spatial && indeterminateFamilies.has(organ)) {
      for (const axis of Object.values(spatial)) axis.precision = null;
    }
    return { poste: id, organ, spatial };
  });
  return [...byFamily, {
    poste: null,
    organ: null,
    spatial: pages.length ? {
      drawing: metrics(0, pages.reduce((n, evaluated) => n + drawing(evaluated, null).fp, 0), 0),
      poste: metrics(0, unattributed.filter((pin) => pin.poste !== null).length, 0),
      dn: metrics(0, unattributed.filter((pin) => pin.dn !== null).length, 0),
    } : null,
  }];
}

function summarize(method: Method, pages: MeasuredPage[], common: Set<MeasuredPage>) {
  const selected = pages.map((page) => ({ page, result: page.results.find((entry) => entry.method === method)! }));
  const rated = selected.flatMap(({ page, result }): EvaluatedPage[] =>
    result.score ? [{ page, result: { ...result, score: result.score } }] : [],
  );
  const spatial = (entries: EvaluatedPage[]) => aggregateSpatial(entries.map(({ result }) => result.score.spatial));
  const by = (key: "dossier" | "support" | "density") => Object.fromEntries([...new Set(pages.map((page) => page[key]))].map((value) => {
    const group = rated.filter(({ page }) => page[key] === value);
    return [value, { evaluatedPages: group.length, expectedPages: pages.filter((page) => page[key] === value).length, spatial: spatial(group) }];
  }));
  return {
    method,
    coverage: {
      expectedPages: pages.length,
      readPages: selected.filter(({ result }) => result.status === "complete").length,
      rasterAbstentions: selected.filter(({ result }) => result.status === "unsupported-raster").length,
      partialPages: selected.filter(({ result }) => result.status === "partial").length,
      evaluatedPages: rated.length,
      evaluatedOccurrences: rated.reduce((n, { page }) => n + page.truth.length, 0),
      expectedOccurrences: pages.reduce((n, page) => n + page.truth.length, 0),
    },
    examples: {
      supplied: selected.reduce((n, { result }) => n + result.suppliedExamples.length, 0),
      paired: rated.reduce((n, { result }) => n + result.score.suppliedExamples.spatiallyPaired, 0),
      duplicateEchoes: rated.reduce((n, { result }) => n + result.score.suppliedExamples.duplicateEchoes, 0),
      annotationTimeMs: null,
    },
    abstentions: {
      poste: rated.reduce((n, { result }) => n + result.score.abstentions.poste, 0),
      dn: rated.reduce((n, { result }) => n + result.score.abstentions.dn, 0),
    },
    // Questions on an installed occurrence (a count lost to a question) and elsewhere (a false count avoided).
    questions: {
      total: rated.reduce((n, { result }) => n + result.questions.length, 0),
      onTruth: rated.reduce((n, { result }) => n + result.questions.filter(({ onTruth }) => onTruth).length, 0),
      elsewhere: rated.reduce((n, { result }) => n + result.questions.filter(({ onTruth }) => !onTruth).length, 0),
    },
    duplicates: rated.reduce((n, { result }) => n + result.score.duplicates, 0),
    contradictions: rated.reduce((n, { result }) => n + result.score.contradictions, 0),
    wholeCorpusSpatial: rated.length === pages.length ? spatial(rated) : null,
    evaluatedSpatial: spatial(rated),
    spatialWithoutSuppliedExamples: aggregateSpatial(rated.map(({ result }) => result.score.withoutSuppliedExamples)),
    commonPageSpatial: spatial(rated.filter(({ page }) => common.has(page))),
    byPoste: spatialByFamily(rated),
    byDossier: by("dossier"),
    bySupport: by("support"),
    byDensity: by("density"),
    quantitiesByDossier: [...new Set(pages.map((page) => page.dossier))].map((dossier) => {
      const scope = selected.filter(({ page }) => page.dossier === dossier);
      const completePages = scope.filter(({ result }) => result.status === "complete");
      return {
        dossier,
        quantities: quantityScore(
          completePages.flatMap(({ result }) => result.pins),
          scope.flatMap(({ page }) => page.truth),
          FICTION_TARGETS,
          completePages.length === scope.length,
        ),
      };
    }),
  };
}

export async function runCountBench(methods: Method[], seed: number) {
  const pages: MeasuredPage[] = [];
  for (const fixture of await fictionalSheets(seed)) pages.push(await measurePage(fixture, methods));
  const common = new Set(pages.filter((page) => page.results.every((result) => result.score !== null)));
  return {
    corpus: "fictional-count-pins",
    corpusSha256: sha256(JSON.stringify(pages.map(({ frame, annotationsSha256 }) => [frame.generation, frame.page, annotationsSha256]))),
    seed,
    targets: FICTION_TARGETS,
    calls: 0,
    humanReview: null,
    commonPages: [...common].map(({ frame }) => frame),
    methods: methods.map((method) => summarize(method, pages, common)),
    readerComparisons: pages.flatMap(({ frame, results }) =>
      results.flatMap((left, i) => results.slice(i + 1).map((right) => ({
        frame, leftMethod: left.method, rightMethod: right.method,
        groups: left.status === "complete" && right.status === "complete"
          ? compareReaders(left.pins, right.pins)
          : null,
      }))),
    ),
    pages,
  };
}
