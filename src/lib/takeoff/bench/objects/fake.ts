import { pointOnPicture, tileAt, type NormalBox } from "@/lib/takeoff/object-reading/grid";
import type { ObjectTileReader, TileReply } from "@/lib/takeoff/object-reading/reader";
import type { ObjectTruthFile } from "@/lib/takeoff/bench/schemas";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import type { ObjectReadingFile } from "./reading-file";
import type { ObjectCounts } from "./score";

// Answers made from the reference, perfect or with one fault, to prove the bench itself: what each fault must cost is
// known before the score is computed. Nothing is sent.

type FileTile = ObjectReadingFile["tiles"][number];
type Said = { kind: string; at: [number, number]; confidence: number; tile: number };
/** What one zone answers, before it becomes the model's JSON. */
type Answer = { said: Said[]; code: string; complete: boolean; lost: boolean; announce: Partial<Record<string, number>> };
type Scene = { objects: Said[]; answers: Map<number, Answer>; metre: number; file: ObjectReadingFile };
/** Counts that must differ from a perfect reading, on the sheet's total; and what the page or its zones must say. */
type Expected = { counts?: Partial<ObjectCounts>; unread?: string[]; duplicates?: number; outside?: number; nothing?: boolean };
/** `apply` spoils the scene and says what it must cost; null when the sheet has nothing to spoil that way. */
export type Fault = { name: string; label: string; apply: (scene: Scene) => Expected | null };

const own = (scene: Scene, said: Said) => scene.answers.get(said.tile)!;
/** Metres from an object to the nearest edge of its zone. */
function fromEdge({ file, metre }: Scene, { at: [x, y], tile }: Said) {
  const [x0, y0, x1, y1] = file.tiles.find((one) => one.tile === tile)!.frame;
  const { width, height } = file.page_size;
  return Math.min(x - x0 * width, x1 * width - x, y - y0 * height, y1 * height - y) / metre;
}
/** The other zones asked, and how far outside each frame an object lies. */
function neighbours({ file, metre, answers }: Scene, { at: [x, y], tile }: Said) {
  const { width, height } = file.page_size;
  return file.tiles.filter((one) => one.tile !== tile && answers.has(one.tile)).map(({ tile: other, frame: [x0, y0, x1, y1] }) => ({
    tile: other, metres: Math.hypot(Math.max(x0 * width - x, x - x1 * width, 0), Math.max(y0 * height - y, y - y1 * height, 0)) / metre }));
}
/** Metres to the nearest other object. */
const alone = ({ objects, metre }: Scene, said: Said) => Math.min(...objects.filter((other) => other !== said).map((other) => Math.hypot(other.at[0] - said.at[0], other.at[1] - said.at[1]))) / metre;
/** Some objects well inside their zone and far from any other, so that a fault does one thing only. */
const quiet = (scene: Scene, count: number) => scene.objects.filter((said) => fromEdge(scene, said) > 1.5 && alone(scene, said) > 1.2).slice(0, count);
/** The zone with the most objects. */
const fullest = (scene: Scene) => [...scene.answers.values()].reduce((best, answer) => (answer.said.length > best.said.length ? answer : best));
const lose = (count: number, unread = 0) => ({ found_alone: -count, found_asked: -count, missed: count, missed_unread: unread });

/** One zone spoilt: all it holds is missed, and known to be. */
const spoilt = (name: string, label: string, reason: string, spoil: (answer: Answer) => void): Fault => ({ name, label, apply: (scene) => {
  const answer = fullest(scene);
  spoil(answer);
  return { counts: lose(answer.said.length, answer.said.length), unread: [reason] };
} });

export const FAULTS: readonly Fault[] = [
  { name: "perfect", label: "réponses justes", apply: () => ({}) },
  { name: "missing", label: "un objet sur dix oublié", apply: (scene) => {
    const gone = scene.objects.filter((_, index) => index % 10 === 0);
    for (const said of gone) own(scene, said).said = own(scene, said).said.filter((other) => other !== said);
    return { counts: lose(gone.length) };
  } },
  { name: "moved", label: "3 objets placés à 1 m", apply: (scene) => {
    const moved = quiet(scene, 3);
    for (const said of moved) said.at = [said.at[0] + scene.metre, said.at[1]];
    return { counts: { ...lose(moved.length), false_alone: moved.length, false_asked: moved.length } };
  } },
  { name: "wrong-kind", label: "2 objets sous un autre nom", apply: (scene) => {
    const renamed = quiet(scene, 2);
    for (const said of renamed) said.kind = scene.file.kinds.find((kind) => kind !== said.kind)!;
    return { counts: { ...lose(renamed.length), false_alone: renamed.length, false_asked: renamed.length } };
  } },
  { name: "doubled", label: "objets de bordure rendus par chaque zone voisine", apply: (scene) => {
    const pairs = scene.objects.flatMap((said) => neighbours(scene, said).filter(({ metres }) => metres < 0.02).map(({ tile }) => ({ said, tile })));
    for (const { said, tile } of pairs) scene.answers.get(tile)!.said.push({ ...said, confidence: 0.8, tile });
    return pairs.length > 0 ? { duplicates: pairs.length } : null;
  } },
  { name: "beyond", label: "un objet de la zone voisine, rendu dans la marge", apply: (scene) => {
    const [pair] = scene.objects.flatMap((said) => neighbours(scene, said).filter(({ metres }) => metres > 0.15 && metres < 0.9).map(({ tile }) => ({ said, tile })));
    if (!pair) return null;
    scene.answers.get(pair.tile)!.said.push({ ...pair.said, tile: pair.tile });
    return { outside: 1 };
  } },
  { name: "outside", label: "un objet de bordure placé 5 cm hors du cadre", apply: (scene) => {
    const said = scene.objects.find((object) => fromEdge(scene, object) < 0.02);
    if (!said) return null;
    const [x0] = scene.file.tiles.find((tile) => tile.tile === said.tile)!.frame;
    said.at = [x0 * scene.file.page_size.width - 0.05 * scene.metre, said.at[1]];
    return { counts: { found_alone: -1, questions: 1 } };
  } },
  { name: "doubtful", label: "4 objets rendus sans certitude", apply: (scene) => {
    const doubtful = quiet(scene, 4);
    for (const said of doubtful) said.confidence = 0.2;
    return { counts: { found_alone: -doubtful.length, questions: doubtful.length } };
  } },
  { name: "two-names", label: "un objet rendu sous deux noms", apply: (scene) => {
    const [said] = quiet(scene, 1);
    if (!said) return null;
    own(scene, said).said.push({ ...said, kind: scene.file.kinds.find((kind) => kind !== said.kind)!, confidence: 0.75 });
    return { counts: { questions: 1, false_asked: 1 } };
  } },
  { name: "empty-zone", label: "une zone répond « rien »", apply: (scene) => {
    const answer = fullest(scene);
    const count = answer.said.length;
    answer.said = [];
    return { counts: lose(count) };
  } },
  { name: "empty-page", label: "toutes les zones répondent « rien »", apply: (scene) => {
    for (const answer of scene.answers.values()) answer.said = [];
    return { counts: lose(scene.objects.length), nothing: true };
  } },
  { name: "empty-and-cut", label: "toutes « rien », dont une réponse coupée", apply: (scene) => {
    const answer = fullest(scene), hidden = answer.said.length;
    for (const one of scene.answers.values()) one.said = [];
    answer.complete = false;
    return { counts: lose(scene.objects.length, hidden), unread: ["truncated"], nothing: true };
  } },
  spoilt("cut", "une réponse coupée", "truncated", (answer) => { answer.complete = false; }),
  spoilt("wrong-code", "un code recopié d’une autre image", "code", (answer) => { answer.code = "XXXX"; }),
  spoilt("lost", "une réponse perdue", "lost", (answer) => { answer.lost = true; }),
  spoilt("contradiction", "une zone annonce plus d’objets qu’elle n’en place", "contradiction", (answer) => {
    answer.announce[answer.said[0].kind] = answer.said.length + 1;
  }),
];

/** The truth's sure objects, each said by the zone that holds its centre. */
function sceneOf(truth: ObjectTruthFile, file: ObjectReadingFile): Scene {
  const { width, height } = file.page_size;
  const asked = file.tiles.filter((tile) => tile.state === "waiting");
  const objects = truth.objects.filter((object) => object.drawn === "yes").flatMap(({ kind, point: at }): Said[] => {
    const tile = tileAt({ x: at[0] / width, y: at[1] / height }, asked.map((one) => ({ ...one, frame: one.frame as NormalBox })));
    return tile ? [{ kind, at: [at[0], at[1]], confidence: 0.9, tile: tile.tile }] : [];
  });
  return { file, objects, metre: 1000 / (MM_PER_POINT * asked[0].denominator),
    answers: new Map(asked.map(({ tile, code }) => [tile, { said: objects.filter((object) => object.tile === tile), code, complete: true, lost: false, announce: {} }])) };
}

function replyOf(tile: FileTile, answer: Answer, file: ObjectReadingFile): TileReply {
  const objets = answer.said.map(({ kind, at, confidence }) => {
    const { x, y } = pointOnPicture({ x: at[0] / file.page_size.width, y: at[1] / file.page_size.height }, tile.picture.frame as NormalBox, tile.frame as NormalBox);
    return { sorte: kind, x: Math.round(x), y: Math.round(y), confiance: confidence };
  });
  const text = JSON.stringify({ code: answer.code, objets,
    nombres: Object.fromEntries(file.kinds.map((kind) => [kind, answer.announce[kind] ?? objets.filter((object) => object.sorte === kind).length])) });
  return { text: answer.lost ? null : answer.complete ? text : text.slice(0, text.length / 2), complete: answer.complete, costNanoUsd: 0 };
}

/** The reader of the fake answers: the product's interface, without a provider behind it. */
function fakeReader(scene: Scene): ObjectTileReader<FileTile, FileTile> {
  return {
    check: async () => {},
    prepare: async (tile) => tile,
    execute: async (tile) => replyOf(tile, scene.answers.get(tile.tile)!, scene.file),
  };
}

/** The sheet as one fault answers it, and what the score must then be, as a difference with the perfect one. */
export async function fakeReading(truth: ObjectTruthFile, empty: ObjectReadingFile, fault: Fault): Promise<{ file: ObjectReadingFile; expected: Expected } | null> {
  const scene = sceneOf(truth, empty);
  const expected = fault.apply(scene);
  if (!expected) return null;
  const reader = fakeReader(scene);
  const tiles = await Promise.all(empty.tiles.map(async (tile) => {
    if (tile.state !== "waiting") return tile;
    await reader.check(tile);
    const { text, complete, costNanoUsd } = await reader.execute(await reader.prepare(tile), {});
    return { ...tile, reply: { text, complete, cost_nano_usd: costNanoUsd } };
  }));
  return { file: { ...empty, tiles }, expected };
}
