import "server-only";

import type { ClaudePart, ClaudeRequest } from "@/lib/ai/access/claude-api";
import { boundClaudeRequest, CLAUDE_IMAGE, claudeImageTokens, costOfClaudeUsage, fitClaudeImage } from "@/lib/ai/access/claude-pricing";
import type { PdfPageCrop } from "@/lib/pdf/page-render-server";
import { drawPictures, OBJECT_RENDER_LIMITS } from "@/lib/takeoff/object-reading/pictures";
import { PIPE_NETWORK_CODES, type PipeNetworkCode } from "@/lib/takeoff/trade-keys";
import { undecidedGroups } from "@/lib/takeoff/vectors/classify";
import type { Box } from "@/lib/takeoff/vectors/geometry";
import { GROUP_EVIDENCE, groupJson } from "@/lib/takeoff/vectors/group-evidence";
import { GROUP_EVIDENCE_IMAGES, planEvidenceImages, type EvidenceImagePlan } from "@/lib/takeoff/vectors/group-evidence-images";
import { startGroupEvidenceRender } from "@/lib/takeoff/vectors/group-evidence-render-server";
import { localModelPageJson } from "@/lib/takeoff/vectors/group-local-model";
import type { prepareVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { layerHoldsNoPipe } from "@/lib/takeoff/vectors/vocabulary";
import { buildCardEvidence, type CardEvidence } from "./card-evidence";
import { CARD_ANSWER_SCHEMA, CARD_BRIEF } from "./card-prompt";
import { SHEET_CARD } from "./reader";

/**
 * The request of a sheet's card, planned and priced from the reading alone, then drawn. What leaves the machine is written
 * here: the brief, the pictures of the sheet, and what the reader took from it near the pens asked. Neither the plan's file,
 * nor the affaire is known to this module, and of what a member said, only the scale they confirmed, which leaves, and which pens
 * not to ask.
 */

/** Pixels for a point of the sheet at most: above, a small sheet would only be enlarged. */
const MAX_SCALE = GROUP_EVIDENCE_IMAGES.legend.maxScale;
/** Up to this long side (an A2), two larger parts show the sheet well enough; four beyond. */
const TWO_TILES_PT = 1_700;
/** How far a part goes over its neighbour, as a share of the sheet. */
const OVERLAP = 0.02;
const MAX_LEGENDS = 2;
/** The facts, in characters, and what the page's own may take of them: the rest is the pens'. */
const MAX_FACTS = 60_000, MAX_PAGE_FACTS = 20_000;
/** « 1M tokens is roughly 2.5M Unicode characters »: https://platform.claude.com/docs/en/about-claude/models/overview */
const TOKENS_PER_CHARACTER = 0.4;

/** A pen as it is asked, its group in the reading, and the networks the reader would take for it. The last two never leave. */
export type CardPen = { alias: string; id: string; networks: readonly PipeNetworkCode[] };
/** A part to send, in order. A picture has its size before it is drawn, never a smaller one than its own. */
type PlannedPart = { type: "text"; text: string } | { type: "image"; width: number; height: number };
export type CardPlan = {
  pens: CardPen[];
  /** The pens left out of the request, shorter than those asked. */
  leftOut: number;
  request: Omit<ClaudeRequest, "parts">;
  parts: PlannedPart[];
  /** How the pictures of `parts` are drawn, in their order: the sheet and its larger parts, then the legends and the pens. */
  sheet: Array<Pick<PdfPageCrop, "box" | "frame" | "scale">>;
  evidence: EvidenceImagePlan;
  /** The most the request can cost, and what it should. */
  boundNanoUsd: number;
  expectedNanoUsd: number;
};

const sizeOf = (box: Box) => ({ width: box.x1 - box.x0, height: box.y1 - box.y0 });
/** A legend or a part of the sheet, as large as Claude reads it whole. */
const pictureOf = (box: Box, maxScale: number = MAX_SCALE) => ({ box, frame: box, ...fitClaudeImage(sizeOf(box), maxScale) });

/** The sheet cut in 2 or 4 parts, along the sides that show them the largest: a long strip is cut across its length only. */
function largerParts({ width, height }: { width: number; height: number }) {
  const count = Math.max(width, height) <= TWO_TILES_PT ? 2 : 4;
  const cuts = [1, 2, 4].filter((columns) => count % columns === 0).map((columns) => {
    const rows = count / columns;
    const edges = (at: number, of: number, side: number) => [Math.max(0, at / of - OVERLAP / 2) * side, Math.min(1, (at + 1) / of + OVERLAP / 2) * side];
    return Array.from({ length: count }, (_, index) => {
      const column = index % columns, row = Math.floor(index / columns), [x0, x1] = edges(column, columns, width), [y0, y1] = edges(row, rows, height);
      return { ...pictureOf({ x0, y0, x1, y1 }), label: `Morceau ${index + 1} sur ${count} : colonne ${column + 1} sur ${columns}, rangée ${row + 1} sur ${rows}.` };
    });
  });
  const smallest = (parts: (typeof cuts)[number]) => Math.min(...parts.map(({ scale }) => scale));
  return cuts.reduce((best, cut) => (smallest(cut) > smallest(best) ? cut : best));
}

/** « plan-client|EVACUATION », « plan-client$0$EVACUATION »: a drawing linked to another gives its file's name to its layers. */
const ownLayerName = (name: string) => name.split(/\||\$\d+\$/).at(-1);

/** The facts that quote a text read on the sheet. */
const QUOTES = new Set(["legende", "codes_du_plan", "libelles_relies_par_rappel", "textes_proches", "lignes_de_legende_de_meme_couleur"]);
/** No text of the plan can close the mark the facts stand in. */
const written = (value: unknown, quoted: boolean) => JSON.stringify(value, (key, fact) => (quoted || !QUOTES.has(key) ? fact : undefined)).replaceAll("<", "\\u003c");

/**
 * What the reader knows of the page and of its pens, as many as there is room for. The layers of the file are not listed: only
 * a pen's own is said. Nor are the guesses of the rules (a colour like a network's, a stroke along one): of a pen they could not
 * name, they are wrong nearly every time. `quoted`: whether the texts are. The reading takes those of the file, not of the print, and
 * does not say which stand on a layer the file hides: when it hides one, none is quoted, and the pictures show those of the sheet. A
 * text hidden in another way (invisible, white, under a white patch) is not known from the others, and is quoted like them.
 */
function factsOf(evidence: CardEvidence, quoted: boolean) {
  const { plan, legende } = localModelPageJson(evidence, 0), codes = evidence.codes.map(({ code, count, colors }) => ({ code, textes: count, ...(colors.length > 0 && { couleurs: colors }) }));
  let rows = legende.length;
  const page = () => written({ plan, legende: legende.slice(0, rows), codes_du_plan: codes }, quoted);
  while (rows > 0 && page().length > MAX_PAGE_FACTS) rows >>= 1;
  const pens: string[] = [];
  let left = MAX_FACTS - page().length;
  for (const candidate of evidence.candidates) {
    const { layer } = candidate.stats;
    // `leader_labels` may give a label to the leader's own ink, which is often an undecided black.
    const said = groupJson({ ...candidate, leader_labels: candidate.pointed_labels.slice(0, GROUP_EVIDENCE.leaderLabels) });
    const pen = written({ ...said, indices_des_regles: undefined, longueur_m: said.longueur_m ?? undefined, ...(layer && { calque: ownLayerName(layer) }) }, quoted);
    left -= pen.length;
    if (left < 0) break;
    pens.push(pen);
  }
  return { page: page(), pens };
}

const textTokens = (text: string) => Math.ceil(text.length * TOKENS_PER_CHARACTER);

/**
 * What would be asked of a sheet, at what price, without drawing nor sending anything. `answered`: the pens a member answered
 * or set aside, by id. « nothing »: no pen waits for a name. « scanned »: the sheet is a picture, no pen is read on it.
 * The pictures show the whole sheet: the caller first refuses a page with a contour and an affaire with masks, and each is asked
 * again before the request leaves.
 */
export function planCard({ model, reading, withoutMember, openToCard }: Pick<ReturnType<typeof prepareVectorPage>, "model" | "reading" | "withoutMember" | "openToCard">,
  answered: ReadonlySet<string>): CardPlan | "nothing" | "scanned" {
  if (reading.mode === "raster") return "scanned";
  const isOpen = openToCard();
  // Asking a pen that no answer could name would be paid for nothing, and one whose layer says it is a door or a duct too.
  const open = undecidedGroups(model, reading.groups).filter((group) => !answered.has(model.groups[group].id) && !layerHoldsNoPipe(model.groups[group].layerName ?? ""))
    .map((group) => ({ group, id: model.groups[group].id, networks: PIPE_NETWORK_CODES.filter((network) => isOpen(group, network)),
      visibleLength_pt: model.groups[group].visibleLength_pt, share: model.groups[group].visibleLength_pt / model.visibleLength_pt }))
    .filter(({ networks }) => networks.length > 0).sort((a, b) => b.visibleLength_pt - a.visibleLength_pt);
  const candidates = open.slice(0, SHEET_CARD.maxPens).map((pen, rank) => ({ ...pen, alias: `G${String(rank + 1).padStart(2, "0")}` }));
  // The facts are the sheet's: a network a member gave to another pen is not printed on it.
  const printed = { ...reading, ...withoutMember().reading };
  if (!candidates.length) return "nothing";
  // A label may point at a pen that is not asked: it is not given to the next one.
  const evidence = buildCardEvidence(model, printed, candidates, new Set(undecidedGroups(model, printed.groups)));
  const { width, height, layers } = model.extraction;
  const facts = factsOf(evidence, layers.every(({ visible }) => visible)), asked = evidence.candidates.slice(0, facts.pens.length);
  // The facts of the first pen alone may be too long.
  if (!asked.length) return "nothing";

  const tiles = largerParts({ width, height }), sheet = [{ ...pictureOf({ x0: 0, y0: 0, x1: width, y1: height }), label: "La feuille entière." }, ...tiles];
  // Only the legends that name networks, those with the pens asked first, then those that name the most. They keep the number the facts give them.
  const shows = (block: number) => asked.reduce((sum, { legend_matches, stats }) => sum + (legend_matches.some((match) => match.block === block) ? stats.length_pt : 0), 0);
  const enlarged = evidence.legendNames.flatMap((names, index) => (names >= 2 ? [{ block: index + 1, names, shown: shows(index + 1) }] : []))
    .sort((a, b) => b.shown - a.shown || b.names - a.names).slice(0, MAX_LEGENDS).map(({ block }) => block).sort((a, b) => a - b);
  // Pens one line drew in several tints are shown together, where the longest is: each is answered by itself.
  const shared = evidence.pictures.map((pens) => pens.flatMap((index) => asked[index] ?? [])).filter((pens) => pens.length > 0);
  const images = planEvidenceImages(model, reading.page, enlarged.map((block) => evidence.legend_blocks[block - 1]), shared.flatMap((pens) => pens.map((pen) => ({ ...pen, focus: pens[0].focus }))));
  const groups = shared.map((pens) => {
    const drawn = pens.map(({ alias }) => images.groups.find((group) => group.alias === alias)!), alias = pens.map((pen) => pen.alias).join(" ");
    return { ...drawn[0], alias, paths: drawn.flatMap(({ paths }) => paths), points: { drawn: drawn.reduce((sum, { points }) => sum + points.drawn, 0), total: drawn.reduce((sum, { points }) => sum + points.total, 0) } };
  });
  const legends = images.legends.map(({ box, scale }, index) => ({ ...pictureOf(box, scale), label: `Légende b${enlarged[index]}, agrandie.` }));
  const panels = 2 * GROUP_EVIDENCE_IMAGES.panelPx, pens = shared.map((together) => ({ width: panels, height: panels,
    label: together.length > 1 ? `Stylos ${together.map(({ alias }) => alias).join(", ")}, ensemble.` : `Stylo ${together[0].alias}.` }));
  const parts: PlannedPart[] = [
    ...[...sheet, ...legends, ...pens].flatMap(({ label, width: w, height: h }): PlannedPart[] => [{ type: "text", text: label }, { type: "image", width: w, height: h }]),
    { type: "text", text: `<faits>\n{"feuille":${facts.page},"stylos":[${facts.pens.join(",")}]}\n</faits>\n\nRends la fiche de ces ${asked.length} stylos, un objet par stylo.` },
  ];
  const request = { effort: SHEET_CARD.effort, system: CARD_BRIEF, schema: CARD_ANSWER_SCHEMA, maxTokens: SHEET_CARD.maxTokens };
  const input = parts.reduce((sum, part) => sum + (part.type === "text" ? textTokens(part.text) : claudeImageTokens(part)),
    textTokens(request.system) + textTokens(JSON.stringify(request.schema)));
  return {
    pens: candidates.slice(0, asked.length).map(({ alias, id, networks }) => ({ alias, id, networks })), leftOut: open.length - asked.length, request, parts,
    sheet: sheet.map(({ box, frame, scale }) => ({ box, frame, scale })),
    evidence: { ...images, groups, legends: legends.map(({ box, scale }) => ({ box, scale })) },
    boundNanoUsd: boundClaudeRequest({ ...request, parts: parts.map((part) => (part.type === "text" ? part : { ...part, mimeType: "image/png", data: "" })) }),
    expectedNanoUsd: costOfClaudeUsage({ input, cacheRead: 0, cacheWrite: 0, output: SHEET_CARD.expectedOutput, region: null }),
  };
}

/**
 * The parts of a planned request, its pictures drawn. Null, and nothing is to be sent: one could not be drawn as the sheet shows
 * it, or Claude would not take it. All together they stay under the 128 MB of a request (https://platform.claude.com/docs/en/api/errors):
 * the sheet's are five, and a pen's weighs less than 1 MB, even full of noise. A heavy sheet may take minutes.
 */
export async function drawCard(bytes: Uint8Array, plan: CardPlan): Promise<ClaudePart[] | null> {
  const { page } = plan.evidence;
  // One after the other: on a heavy sheet each takes more than a gigabyte, in a process of its own.
  const sheet = await drawPictures(bytes, page, plan.sheet.map((picture) => ({ picture })), []).catch(() => null);
  // A scan or a background missing from the sheet would be read as white paper.
  if (!sheet || sheet.droppedImages > 0) return null;
  // What a legend or a pen lacks of a very large image, the sheet has shown. A heavy sheet goes past the minute pens usually have.
  const { legends, groups } = await startGroupEvidenceRender(bytes, page, { timeoutMs: OBJECT_RENDER_LIMITS.timeoutMs }).draw(plan.evidence);
  const pictures = [...sheet.images, ...legends, ...groups];
  const parts: ClaudePart[] = [];
  for (const part of plan.parts) {
    if (part.type === "text") {
      parts.push(part);
      continue;
    }
    const picture = pictures.shift();
    if (!picture || picture.data.length > CLAUDE_IMAGE.maxBase64) return null;
    const { mimeType, data, width, height } = picture;
    parts.push({ type: "image", mimeType, data, width, height });
  }
  return parts;
}
