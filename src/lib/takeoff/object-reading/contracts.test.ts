import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

import { OBJECT_BOOK_LIMITS, OBJECT_KIND_HOLDS, OBJECT_READING_STOPS, objectBookSchema, objectReadingRefusal, objectTileAnswerSchema } from "./contracts";

// Where the server, the database and the screen could disagree: a book one accepts and the other refuses, a refusal
// that reaches the person as a code, a paid answer the database cannot store.

const [migration, marksMigration] = ["20261223040000_takeoff_object_reading.sql", "20261223064000_takeoff_object_marks.sql"]
  .map((name) => fs.readFileSync(path.join(process.cwd(), "supabase/migrations", name), "utf8"));
const planFileId = "0b7ec000-0000-4000-8000-000000000100", sha256 = "a".repeat(64);
const example = { planFileId, sha256, page: 1, box: [0.1, 0.1, 0.2, 0.2], sentence: "Deux triangles tête-bêche" };
const kind = { key: "vanne", label: "Vanne", counts: "vanne d’arrêt", excludes: "", itemId: null, enabled: true, examples: [example] };
const book = { revision: 0, kinds: [kind], masks: [{ sha256, page: 1, box: [0.8, 0.8, 1, 1] }] };
const kinds = (length: number, examples: number) => Array.from({ length }, (_, i) => ({ ...kind, key: `sorte-${i}`, examples: Array(examples).fill(example) }));

it("accepts a book", () => expect(objectBookSchema.parse(book)).toEqual(book));

it.each([
  ["the same kind twice", { kinds: [kind, kind] }],
  ["a kind too many", { kinds: kinds(25, 0) }],
  ["too many examples in all", { kinds: kinds(4, 8) }],
  ["a frame off the sheet", { masks: [{ sha256, page: 1, box: [0.8, 0.8, 1.1, 1] }] }],
  ["a frame without extent", { masks: [{ sha256, page: 1, box: [0.8, 0.8, 0.8, 1] }] }],
  ["an image instead of a place on a plan", { kinds: [{ ...kind, examples: [{ ...example, data: "AAAA" }] }] }],
])("refuses %s", (_, change) => expect(objectBookSchema.safeParse({ ...book, ...change }).success).toBe(false));

it.each([
  ["80 caractères au plus", { kinds: [{ ...kind, label: "é".repeat(81) }] }],
  ["à remplir", { kinds: [{ ...kind, counts: "  " }] }],
  ["24 sortes au plus", { kinds: kinds(25, 0) }],
  ["8 exemples au plus par sorte", { kinds: kinds(1, 9) }],
  ["30 exemples au plus", { kinds: kinds(4, 8) }],
  ["40 zones masquées au plus", { masks: Array(41).fill(book.masks[0]) }],
])("tells the person what to change: %s", (sentence, change) => {
  expect(objectBookSchema.safeParse({ ...book, ...change }).error?.issues[0].message).toContain(sentence);
});

it("keeps a book the database can store", () => {
  const pasted = { ...kind, label: "Va\0nne", counts: "\ud800vanne d’arrêt", examples: [{ ...example, sentence: "Deux triangles\0 tête-bêche" }] };
  expect(objectBookSchema.parse({ ...book, kinds: [pasted] })).toEqual(book);
  expect(objectBookSchema.safeParse({ ...book, kinds: [{ ...kind, label: "\0" }] }).success).toBe(false);
});

it("accepts no book the table would find too long", () => {
  const { label, rule, sentence, masks } = OBJECT_BOOK_LIMITS;
  const longest = objectBookSchema.parse({ revision: 0, masks: Array(masks).fill(book.masks[0]),
    kinds: kinds(24, 0).map((one, i) => ({ ...one, label: "€".repeat(label), counts: "€".repeat(rule), excludes: "€".repeat(rule), itemId: planFileId,
      examples: Array(i < 15 ? 2 : 0).fill({ ...example, sentence: "€".repeat(sentence) }) })) });
  const limit = (column: string) => Number(new RegExp(`octet_length\\(${column}::text\\) <= (\\d+)`).exec(migration)?.[1]);
  expect(Buffer.byteLength(JSON.stringify(longest.kinds))).toBeLessThan(limit("kinds") * 0.9);
  expect(Buffer.byteLength(JSON.stringify(longest.masks))).toBeLessThan(limit("masks") * 0.9);
});

it("has a sentence for every refusal and every stop of the database", () => {
  const raised = [...new Set(migration.match(/TAKEOFF_OBJECTS_[A-Z_]+/g))];
  expect(raised.length).toBeGreaterThan(10);
  expect(raised.filter((code) => objectReadingRefusal(code) === null)).toEqual([]);
  expect(objectReadingRefusal("Failed to fetch")).toBeNull();
  // The reasons that end a reading; the others are about one zone or one lease.
  const reasons = [...migration.matchAll(/(?:then|else) '([A-Z_]+)'/g)].map(([, reason]) => reason).filter((reason) => !reason.startsWith("TAKEOFF_"));
  const passing = ["STOPPED", "ALREADY_READ", "IN_FLIGHT", "ATTEMPTS_SPENT", "UNREAD", "CAPACITY_HELD"];
  const ends = reasons.filter((reason) => !passing.includes(reason));
  expect(ends.length).toBeGreaterThan(3);
  expect(Object.keys(OBJECT_READING_STOPS)).toEqual(expect.arrayContaining([...ends, "PERSON"]));
  // The database keeps a reason of its own shape only (takeoff_object_readings.stop_reason).
  expect(Object.keys(OBJECT_READING_STOPS).filter((reason) => !/^[A-Z][A-Z_]{1,59}$/.test(reason))).toEqual([]);
});

it("has a sentence for every refusal of the marks, and for every reason to hold them back", () => {
  const raised = [...new Set(marksMigration.match(/TAKEOFF_OBJECTS_[A-Z_]+/g))];
  expect(raised.length).toBeGreaterThan(4);
  expect(raised.filter((code) => objectReadingRefusal(code) === null)).toEqual([]);
  const held = [...marksMigration.matchAll(/then '([a-z_]+)'$/gm)].map(([, reason]) => reason);
  // The database knows nothing of a kind without a poste, nor of one that the book no longer counts.
  expect([...held, "no_poste", "off"].sort()).toEqual(Object.keys(OBJECT_KIND_HOLDS).sort());
});

it("keeps an answer the database can store", () => {
  const picture = { width: 100, height: 100, frame: [10, 10, 90, 90] };
  expect(objectTileAnswerSchema.parse({ code: "ACDE", picture, text: "{\"a\":\"\0é\ud83d\ude00\ud800\"}", complete: true }).text).toBe("{\"a\":\"é\ud83d\ude00\"}");
  expect(objectTileAnswerSchema.parse({ code: "ACDE", picture, text: null, complete: false }).text).toBeNull();
});
