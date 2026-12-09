import { z } from "zod";

export const WIDE_PAGE = 700;
export const COUNT_MARK_READER_VERSION = "1";
export const MARK_SCOPE_REFUSAL =
  "Les pages choisies dépassent la limite de 24 appels de repérage. Choisissez la page affichée seule ou désactivez les propositions.";
export const countMarkScheduleSchema = z
  .object({
    pages: z
      .array(z.object({ page: z.number().int().positive(), width_points: z.number().positive() }).strict())
      .min(1)
      .max(6),
    tile_calls: z.number().int().min(4).max(24),
    other_calls: z.number().int().min(1).max(80),
    total_calls: z.number().int().min(5).max(104),
  })
  .strict();
export type CountMarkSchedule = z.infer<typeof countMarkScheduleSchema>;

export function countMarkSchedule(pages: CountMarkSchedule["pages"], otherCalls: number): CountMarkSchedule {
  const tileCalls = pages.reduce((n, sheet) => n + (sheet.width_points > WIDE_PAGE ? 6 : 4), 0);
  const schedule = countMarkScheduleSchema.safeParse({
    pages,
    tile_calls: tileCalls,
    other_calls: otherCalls,
    total_calls: tileCalls + otherCalls,
  });
  if (!schedule.success || pages.some((sheet, i) => i > 0 && sheet.page <= pages[i - 1].page))
    throw new Error(MARK_SCOPE_REFUSAL);
  return schedule.data;
}

// Qualification is an owner decision on a versioned reader, model, effort and family.
export const COUNT_MARK_QUALIFICATIONS: readonly {
  reader: string;
  version: string;
  family: string;
  model: string;
  effort: string | null;
}[] = [];
export function countMarkReaderStatus(
  reader: string,
  family: string,
  model = "",
  effort: string | null = null,
  version = COUNT_MARK_READER_VERSION,
) {
  return COUNT_MARK_QUALIFICATIONS.some(
    (q) =>
      q.reader === reader && q.version === version && q.family === family && q.model === model && q.effort === effort,
  )
    ? "qualifié"
    : "non qualifié";
}

export const tileStatus = z.enum(["read", "truncated", "failed", "unknown", "not_read"]);
export const markPageCoverageSchema = z
  .object({
    page: z.number().int().positive(),
    vector_state: z.enum(["read", "no_layer", "failed", "not_read"]),
    tiles: z.array(tileStatus).min(4).max(6),
    limited: z.boolean(),
  })
  .strict();
export const markCoverageSchema = z.array(markPageCoverageSchema).max(6);
export type MarkCoverage = z.infer<typeof markCoverageSchema>;

/**
 * A page read by sanitary block (count-mark-blocks.ts), published beside its coverage (provider_meta.count_mark_blocks; the
 * coverage's own form is the database's): each block's slot of the sealed grid (1-based), its letters, its status, and
 * whether its render left out a picture that may stand in its image.
 */
export const markBlockSchema = z.object({
  tile: z.number().int().min(1).max(6),
  letters: z.array(z.string().regex(/^[A-Z]$/)).min(1).max(26),
  status: tileStatus,
  render_incomplete: z.literal(true).optional(),
}).strict();
export const markBlocksSchema = z.array(z.object({ page: z.number().int().positive(),
  blocks: z.array(markBlockSchema).min(1).max(6) }).strict()).max(6);
export type MarkBlocks = z.infer<typeof markBlocksSchema>;
/** A page's coverage as the screens show it: with its blocks when it was read by block. */
export const markPageCoverageViewSchema = markPageCoverageSchema.extend({ blocks: z.array(markBlockSchema).max(6).optional() });
export type MarkPageCoverageView = z.infer<typeof markPageCoverageViewSchema>;

const vectors = {
  read: "Dessin lu",
  no_layer: "Page sans couche vectorielle",
  failed: "Lecture du dessin en échec",
  not_read: "Dessin non lu",
};
const tiles = {
  read: "lue",
  truncated: "tronquée",
  failed: "en échec",
  unknown: "de consommation inconnue",
  not_read: "non lue",
};

const blockStates = {
  read: "lu",
  truncated: "tronqué",
  failed: "en échec",
  unknown: "de consommation inconnue",
  not_read: "non lu",
};

/**
 * The blocks of a page read by block, against its `confirmed` calls: « Blocs H, D, I lus (3 appels sur 6 confirmés) », then
 * each block not read and why (« Bloc I non lu : image du plan absente du rendu »). A call is a block whose image was sent.
 */
export function describeMarkBlocks(blocks: ReadonlyArray<z.infer<typeof markBlockSchema>>, confirmed: number) {
  const name = (block: z.infer<typeof markBlockSchema>) => block.letters.join("+");
  const read = blocks.filter((block) => block.status === "read");
  const calls = blocks.filter((block) => block.status !== "not_read").length;
  const counted = `(${calls} appel${calls > 1 ? "s" : ""} sur ${confirmed} confirmé${confirmed > 1 ? "s" : ""})`;
  const parts = [read.length === 0 ? `Aucun bloc lu ${counted}`
    : `${read.length > 1 ? "Blocs" : "Bloc"} ${read.map(name).join(", ")} ${read.length > 1 ? "lus" : "lu"} ${counted}`];
  for (const block of blocks) {
    if (block.status === "read") continue;
    parts.push(block.render_incomplete ? `Bloc ${name(block)} non lu : image du plan absente du rendu`
      : `Bloc ${name(block)} ${blockStates[block.status]}`);
  }
  return parts.join(" · ");
}

export function describeMarkCoverage(coverage: MarkPageCoverageView) {
  const head = `Page ${coverage.page} · ${vectors[coverage.vector_state]}`;
  if (coverage.blocks?.length) {
    const tail = coverage.limited ? " · Limite de publication atteinte, une partie des propositions a été écartée" : "";
    return `${head} · ${describeMarkBlocks(coverage.blocks, coverage.tiles.length)}${tail}`;
  }
  const read = coverage.tiles.filter((tile) => tile === "read").length;
  const parts = [head, `${read} tuiles lues sur ${coverage.tiles.length}`];
  coverage.tiles.forEach((status, index) => {
    if (status !== "read") parts.push(`Tuile ${index + 1} ${tiles[status]}`);
  });
  if (coverage.limited) parts.push("Limite de publication atteinte, une partie des propositions a été écartée");
  return parts.join(" · ");
}

/** The published coverage, each page with its blocks when it was read by block (`blocks`: provider_meta.count_mark_blocks). */
export function publishedMarkCoverage(value: unknown, blocks?: unknown): MarkPageCoverageView[] | undefined {
  const result = markCoverageSchema.safeParse(value);
  if (!result.success) return undefined;
  const byBlock = markBlocksSchema.safeParse(blocks ?? []);
  const pages = byBlock.success ? byBlock.data : [];
  return result.data.map((sheet) => {
    const read = pages.find((entry) => entry.page === sheet.page)?.blocks;
    return read ? { ...sheet, blocks: read } : sheet;
  });
}
