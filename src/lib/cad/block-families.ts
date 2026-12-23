// The families of a drawing's objects. A Revit export gives each placed object
// a block of its own: « Radiateur - 600x1000-412233-RDC », the family and type,
// then a number, then the view. Counted by block name such a plan lists
// hundreds of lines of one; without what the export added it lists what is
// bought. Nothing here is told by the draughtsman's own names, which are kept
// as they are: « VANNE-100-PN16 » is a name, not a number and a view.

import { stripAccents } from "@/lib/text/fold";
import { cadOpenGates, type CadDrawing } from "./model";
import { byName } from "./name-order";
import type { CadMeasureOptions } from "./quantities";

/** « object » is bought and counted, « fitting » joins two runs, « mark » only says something about the plan. */
export type CadFamilyKind = "object" | "fitting" | "mark";

export type CadFamily = {
  name: string;
  kind: CadFamilyKind;
  count: number;
  /** Layers its objects sit on, the most used first. */
  layers: string[];
  /** Objects drawn at the very place of another of the same family. */
  stacked: number;
};

export type CadFamilies = {
  families: CadFamily[];
  /** Objects whose block carries no name of its own. */
  unnamed: number;
};

/** « Plan de fond$0$Vanne » and « Plan de fond|Vanne »: a name of an attached drawing, bound or not. */
export const withoutXrefPrefix = (name: string) => name.replace(/^.*(?:\$\d+\$|\|)(?=[^$|]+$)/, "");

/** What an export adds after the type of an object: its number, or a variant « V12 », then the view. */
type Suffix = { at: number; view: string; sure: boolean };

function suffixesOf(name: string): Suffix[] {
  const typeAt = name.indexOf(" - ");
  if (typeAt < 0) return [];
  const found: Suffix[] = [];
  for (const match of name.matchAll(/-(\d+|V\d+)(?=-\S)/g)) {
    if (match.index <= typeAt + 2) continue;
    found.push({ at: match.index, view: name.slice(match.index + match[0].length + 1), sure: /^V|^\d{5}/.test(match[1]) });
  }
  return found;
}

/**
 * The family of each block name, the names of one drawing read together: a view closes the name of many objects,
 * so that it is known from the numbers that cannot be anything else, then taken off every name that ends by it.
 */
export function blockFamilyNames(names: readonly string[]): string[] {
  const clean = names.map(withoutXrefPrefix);
  const suffixes = clean.map(suffixesOf);
  const votes = new Map<string, number>();
  for (const list of suffixes) for (const { view, sure } of list) if (sure) votes.set(view, (votes.get(view) ?? 0) + 1);
  return clean.map((name, index) => {
    let best: Suffix | null = null;
    for (const suffix of suffixes[index]) {
      const count = votes.get(suffix.view) ?? 0;
      if (count > 0 && (best === null || count > votes.get(best.view)!)) best = suffix;
    }
    const kept = best === null ? name : name.slice(0, best.at);
    // « Attente - Attente »: a family of one type repeats its name.
    const [family, ...type] = kept.split(" - ");
    return type.length > 0 && type.join(" - ").trim() === family.trim() ? family.trim() : kept.trim();
  });
}

const words = (name: string) => stripAccents(name).toLowerCase().replace(/([a-z])(?=\d)/g, "$1 ").replace(/[^a-z0-9]+/g, " ");
const FITTING = /coude|reduc|raccord|piquage|manchon|bouchon|derivation|culotte|bride|transformation|\bte\b|tedroit|teoblique|\btr rond|trrond|elbow|\btee\b|fitting|reducer|coupling|transition|takeoff|union\b/;
/** Bought pieces whose name or layer also speaks of a fitting. */
const NOT_FITTING = /nourrice|collecteur|plenum|robinet|vanne|clapet/;
const MARK = /fleche|\btag\b|etiquette|\blogo\b|cartouche|grid head|\bquadrillage|\bnord\b|north arrow|symbole de niveau|level head|section head|\brepere|title ?block|callout|annotation|\bnuage|\bcote\b|arrow/;
const MARK_LAYER = /\biden\b|\banno|\bdetl\b|\bsymb\b|\btxt\b|\btexte|\bcartouche|\bgenm\b|\btext\b/;
const FITTING_LAYER = /raccord|fitting/;

function kindOf(name: string, layer: string): CadFamilyKind {
  const said = words(name), on = words(layer);
  if (MARK.test(said) || MARK_LAYER.test(on)) return "mark";
  if ((FITTING.test(said) || FITTING_LAYER.test(on)) && !NOT_FITTING.test(said)) return "fitting";
  return "object";
}

/** A drawing laid under this one, placed as a block: what it holds is the plan of someone else. */
const isBackground = (name: string) => /[._]dwg(?:$|__|-)/i.test(name);

/**
 * The drawn objects by family, as one counts them on the plan: a block placed inside another is a part of it, unless
 * the outer one only carries a drawing (an attached one).
 */
export function cadFamilies(drawing: CadDrawing, options: Pick<CadMeasureOptions, "shown"> = {}): CadFamilies {
  const { blocks, inserts, layers, paths, points } = drawing;
  const shown = (layer: number) => (options.shown ? options.shown[layer] === true : layers[layer].visible);
  const open = cadOpenGates(drawing, shown);
  const names = blockFamilyNames(blocks.map((block) => block.label));
  const background = names.map(isBackground);

  // Where a block is drawn: an export places its objects at the origin and draws them where they are.
  const places = blockPlaces(paths, points, blocks.length);

  type Group = { name: string; kinds: Map<CadFamilyKind, number>; layers: Map<string, number>; count: number; places: Set<string>; stacked: number };
  const groups = new Map<string, Group>();
  let unnamed = 0;
  /** By occurrence: 1 when it carries others and is not itself an object. */
  const carrier = new Uint8Array(inserts.length);
  inserts.forEach((insert, index) => {
    const block = blocks[insert.block];
    if (insert.parent >= 0 && carrier[insert.parent] === 0) return;
    if (block.xref) { carrier[index] = 1; return; }
    if (background[insert.block]) return;
    if (!shown(insert.layer) || (insert.gate >= 0 && open[insert.gate] !== 1)) return;
    if (block.anonymous && block.label === block.name) { unnamed += 1; return; }
    const name = names[insert.block], layer = withoutXrefPrefix(layers[insert.layer].name), kind = kindOf(name, layer);
    // The same block may be an object here and its sign in a legend or a tag there: one is counted, the other is not.
    const key = `${kind === "mark" ? "mark" : ""}|${name.toUpperCase()}`;
    let group = groups.get(key);
    if (!group) groups.set(key, group = { name, kinds: new Map(), layers: new Map(), count: 0, places: new Set(), stacked: 0 });
    group.count += 1;
    group.kinds.set(kind, (group.kinds.get(kind) ?? 0) + 1);
    group.layers.set(layer, (group.layers.get(layer) ?? 0) + 1);
    const place = [insert.x, insert.y, insert.rotation, insert.scaleX, insert.scaleY].map((value) => value.toFixed(4)).join(" ") + (places[insert.block] ?? "");
    if (group.places.has(place)) group.stacked += 1; else group.places.add(place);
  });
  const families = [...groups.values()].map((group): CadFamily => ({
    name: group.name, kind: mostUsed(group.kinds)[0], count: group.count, layers: mostUsed(group.layers), stacked: group.stacked,
  }));
  return { families: families.sort((a, b) => b.count - a.count || byName(a.name, b.name)), unnamed };
}

const mostUsed = <T>(counts: Map<T, number>): T[] => [...counts].sort((a, b) => b[1] - a[1]).map(([value]) => value);

/** The box each block draws at, for blocks of one occurrence: two blocks of one family in one box are one object drawn twice. */
function blockPlaces(paths: CadDrawing["paths"], points: Float64Array, blocks: number): (string | undefined)[] {
  const boxes: ([number, number, number, number] | undefined)[] = new Array(blocks);
  for (let index = 0; index < paths.count; index += 1) {
    const block = paths.block[index];
    if (block < 0) continue;
    const box = (boxes[block] ??= [Infinity, Infinity, -Infinity, -Infinity]);
    for (let at = paths.start[index], end = at + paths.size[index]; at < end; at += 1) {
      const x = points[2 * at], y = points[2 * at + 1];
      if (x < box[0]) box[0] = x;
      if (y < box[1]) box[1] = y;
      if (x > box[2]) box[2] = x;
      if (y > box[3]) box[3] = y;
    }
  }
  return boxes.map((box) => box && ` ${box.map((value) => value.toFixed(4)).join(" ")}`);
}
