import { describe, expect, it } from "vitest";

import { OBJECT_READING_REFUSALS, type ObjectBook, type ObjectReadingStatus } from "./contracts";
import { aboutEuros, againEuroCents, kindSigns, kindStep, moreZonesEuroCents, newObjectKind, postesLike, readingProgress, wayOut, withAdditions } from "./screen";

const kind = (key: string, label: string) => ({ key, label, counts: label, excludes: "", itemId: null, enabled: true, examples: [] });
const tile = (state: ObjectReadingStatus["tiles"][number]["state"], n = 1): ObjectReadingStatus["tiles"][number] =>
  ({ tile: n, frame: [0, 0, 0.5, 0.5], denominator: 50, state, unreadReason: state === "unread" ? "lost" : null, mayReread: state === "unread" });

describe("les lettres d’une sorte sur le plan", () => {
  it("les distingue toujours, accents et mots de liaison mis à part", () => {
    const signs = kindSigns([["wc", "WC"], ["lavabo", "Lavabo"], ["evier", "Évier"], ["siphon", "Siphon de sol"], ["vanne", "Vanne"], ["vase", "Vase"], ["valve", "Valve"], ["va", "VA"]]
      .map(([key, label]) => ({ key, label })));
    expect(Object.fromEntries(signs)).toMatchObject({ wc: "WC", lavabo: "La", evier: "Év", siphon: "SS", vanne: "Va", vase: "Vs", valve: "Vl" });
    expect(new Set([...signs.values()].map((sign) => sign.toLowerCase())).size).toBe(8);
  });
});

describe("une sorte ajoutée", () => {
  it("part de son nom, avec une clé que le carnet accepte et n’a pas encore", () => {
    expect(newObjectKind("  Bouche d’extraction ", [])).toMatchObject({ key: "bouche-d-extraction", label: "Bouche d’extraction", counts: "Bouche d’extraction", enabled: true, itemId: null });
    expect(newObjectKind("3 voies", [])?.key).toBe("voies");
    expect(newObjectKind("Vanne !", [kind("vanne", "Vanne")])?.key).toBe("vanne-2");
  });

  it("ne reprend pas un nom vide ou déjà pris", () => {
    expect(newObjectKind("  ", [])).toBeNull();
    expect(newObjectKind("evier", [kind("evier", "Évier")])).toBeNull();
  });
});

describe("le poste d’une sorte", () => {
  const postes = ["Lavabos", "Siphons de sol", "Siphon de lavabo", "Vannes d’arrêt", "Vannes DN 20", "WC suspendus"].map((label) => ({ label }));
  it.each([
    ["Siphon de sol", ["Siphons de sol"]], ["WC", ["WC suspendus"]], ["Vanne", ["Vannes d’arrêt", "Vannes DN 20"]], ["Lavabo", ["Lavabos", "Siphon de lavabo"]], ["Évier", []], ["de", []],
  ])("« %s » se retrouve dans %j", (label, like) => expect(postesLike(label, postes).map((poste) => poste.label)).toEqual(like));
});

describe("le carnet qu’un autre a changé", () => {
  const place = (at: number) => ({ sha256: "a".repeat(64), page: 1, box: [at, 0, at + 0.1, 0.1] as [number, number, number, number] });
  const example = (at: number) => ({ ...place(at), planFileId: "plan", sentence: "Lavabo" });
  const book = (revision: number, kinds: ObjectBook["kinds"], masks: ObjectBook["masks"]): ObjectBook => ({ revision, kinds, masks });

  it("reçoit ce qui a été ajouté ici, sans rendre ce qu’il a retiré ni redonner ce qu’il a déjà", () => {
    const lavabo = kind("lavabo", "Lavabo"), before = book(4, [{ ...lavabo, examples: [example(0)] }, kind("wc", "WC")], [place(0)]);
    const mine = book(4, [{ ...lavabo, examples: [example(0), example(0.2)] }, kind("wc", "WC"), kind("extincteur", "Extincteur")], [place(0), place(0.3), place(0.5)]);
    const stored = book(7, [{ ...lavabo, label: "Lavabo collectif" }], [place(0.5)]);
    expect(withAdditions(stored, before, mine)).toEqual(book(7, [{ ...lavabo, label: "Lavabo collectif", examples: [example(0.2)] }, kind("extincteur", "Extincteur")], [place(0.5), place(0.3)]));
  });
});

describe("ce qu’une lecture montre", () => {
  it("compte les zones envoyées, jamais les blanches, et dit non lues celles qui n’attendent plus rien", () => {
    const tiles = [tile("blank"), tile("read"), tile("unread"), tile("waiting")];
    expect(readingProgress({ tiles, state: "reading" })).toMatchObject({ total: 3, done: 2, unread: [{ state: "unread" }] });
    expect(readingProgress({ tiles, state: "stopped" })).toMatchObject({ total: 3, done: 2, unread: [{ state: "unread" }, { state: "waiting" }] });
  });

  it("dit un prix à retenir", () => {
    expect([aboutEuros(47), aboutEuros(299), aboutEuros(712)]).toEqual(["0,47 €", "2,99 €", "7 €"]);
    expect(moreZonesEuroCents({ tiles: [tile("waiting")], state: "stopped", costNanoUsd: 0 }, 1)).toBeNull();
  });

  it("propose un plafond qui laisse finir la lecture, sans dépasser celui de l’entreprise", () => {
    const status = { tiles: [tile("read"), tile("read", 2), tile("waiting", 3), tile("waiting", 4)], state: "stopped" as const, costNanoUsd: 0, heldNanoUsd: 0 };
    const price = { estimateEuroCents: 400, ceilingEuroCents: 550, maxCeilingEuroCents: 2000 };
    // Half of the sheet is left, or one zone of four, and the margin of the first offer, up to the next half euro.
    expect(againEuroCents(status, { action: "resume" }, price)).toEqual({ estimateEuroCents: 200, ceilingEuroCents: 350 });
    expect(againEuroCents(status, { action: "reread", tiles: [2] }, price)).toEqual({ estimateEuroCents: 100, ceilingEuroCents: 250 });
    expect(againEuroCents(status, { action: "resume" }, { ...price, maxCeilingEuroCents: 300 }).ceilingEuroCents).toBe(300);
    // What was read tells what a zone costs here: half of what was expected.
    expect(againEuroCents({ ...status, costNanoUsd: 1_070_000_000 }, { action: "resume" }, price)).toEqual({ estimateEuroCents: 99, ceilingEuroCents: 350 });
  });
});

describe("ce qu’il reste à faire d’une sorte", () => {
  it.each([
    ["rien n’est vu", { objects: 0, toPropose: 0, held: null }, true, null],
    ["ses repères sont posés", { objects: 3, toPropose: 0, held: null }, true, "check"],
    ["la lecture court encore", { objects: 3, toPropose: 3, held: null }, false, null],
    ["ses repères n’ont pas pu être posés", { objects: 3, toPropose: 3, held: null }, true, "propose"],
    ["elle n’a pas de poste", { objects: 3, toPropose: 3, held: "no_poste" }, true, "link"],
    ["son poste a disparu", { objects: 3, toPropose: 3, held: "poste_removed" }, true, "link"],
    ["son poste est décidé", { objects: 3, toPropose: 3, held: "decided" }, true, "again"],
    ["son plan est au devis", { objects: 3, toPropose: 3, held: "sent" }, true, null],
  ] as const)("quand %s", (_when, given, ended, step) => expect(kindStep(given, ended)).toBe(step));
});

describe("la sortie d’un refus", () => {
  it("est celle que sa phrase annonce", () => {
    const ways = Object.fromEntries(Object.keys(OBJECT_READING_REFUSALS).map((code) => [code.replace("TAKEOFF_OBJECTS_", ""), wayOut(code)]));
    expect(ways).toEqual({
      DISABLED: null, FORBIDDEN: null, NOT_LOCAL: null, NOT_PAYER: null, ATTEMPTS_SPENT: null, IMAGE_MISSING: null,
      INVALID: "reopen", NOT_FOUND: "reopen", INTENT_CONFLICT: "reopen", PLAN_UNKNOWN: "reopen", PLAN_REPLACED: "reopen",
      BOOK_STALE: "reload_book", BOOK_CHANGED: "reload_book", POSTE_UNKNOWN: "reload_book",
      SHEET_CHANGED: "price", CEILING_TOO_HIGH: "price", READER_CHANGED: "anew",
      NO_KIND: "book", NOTHING_TO_READ: "book", EXAMPLE_GONE: "book", EXAMPLE_UNDRAWN: "book",
      KEY_REQUIRED: "key", SCALE_REQUIRED: "scale", TOO_MANY_ZONES: "mask", RUNNING: "follow", HELD: "retry", MARKS_CHANGED: "retry",
    });
  });

  it("réessaie sans réponse ou sur une panne, et redemande le prix quand la clé a changé", () => {
    expect([wayOut(null), wayOut("INTERNAL_ERROR"), wayOut("AI_CONNECTION_CHANGED")]).toEqual(["retry", "retry", "price"]);
  });
});
