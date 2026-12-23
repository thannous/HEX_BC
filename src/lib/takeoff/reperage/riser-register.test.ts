import { describe, expect, it } from "vitest";
import { frenchMetres, registerQuantities, type StoredVertical, type StoredVerticalRegister, type StoredVerticalRun } from "../vertical-register";
import type { LocatedPassage } from "./chain-passages";
import { chainRisers, DEFAULT_HEIGHT_NOTE, riserMetres, type RiserChain } from "./chain-risers";
import type { Calage, Mark, Reperage } from "./model";
import { numberRisers, riserEntries, riserHeights, sharedSpots, withRiserRuns } from "./riser-register";
import { circle, stack } from "./risers.test-fixtures";

const FRAME = { id: "f", frame_denominator: 50 };
const UNKNOWN = [null, null, null];
const COLUMN = [circle(0, 5, "ud"), circle(1, 5, "ud"), circle(2, 5, "d")];
/** A tronçon from one level up to another, as the estimator typed it. */
const run = (bottom: number, top: number, over: Partial<StoredVerticalRun> = {}): StoredVerticalRun => ({
  id: "r" + bottom + top, position: bottom, bottom_level_id: "l" + bottom, bottom_level_label: stack()[bottom].level, top_level_id: "l" + top,
  top_level_label: stack()[top]?.level ?? null, crosses_top_slab: true, typed_height_m: null, extra_length_m: 0, extra_note: null, material: "FONTE", diameter: "DN 100", ...over,
});
/** A vertical of the rubric: « EU.1 », its tronçons, and its marks by level, in metres along the sheet. */
type Typed = { name: string; runs?: StoredVerticalRun[]; marks?: Record<number, number> };
const mayBe = (name: string) => `${name} peut déjà compter ces niveaux. Si c’est elle, donnez son numéro.`;

function affaire(verticals: Typed[] = [], altitudes?: readonly (number | null)[]) {
  const register: StoredVerticalRegister = {
    revision: 3, stack_revision: 1, levels: stack(altitudes), shafts: [],
    verticals: verticals.map(({ name, runs = [] }, rank): StoredVertical => ({
      id: name, nature: name.split(".")[0], number: name.split(".")[1], shaft_id: null, rank, note: "à garder", set_by: "", set_at: "", runs,
    })),
  };
  const marks = verticals.flatMap(({ name, marks: placed = {} }) => Object.entries(placed).map(([rank, metres]) =>
    ({ id: name + rank, revision: 1, frame_id: "f", vertical_id: name, level_id: "l" + rank, ...circle(+rank, metres, "").framePoint, replace: false, review: false }) as Mark));
  return { register, marks };
}
/** The proposals beside that rubric, each under its number; `renamed`: the first one under another. */
function propose(passages: LocatedPassage[], verticals: Typed[] = [], altitudes?: readonly (number | null)[], changed: (affaire: { register: StoredVerticalRegister; data: Reperage }) => void = () => {}) {
  const { register, marks } = affaire(verticals, altitudes);
  const calages = passages.map((p) => ({ ...p.calage, id: p.calage.source_id, revision: 1, building: "", linked: true, review: false, status: "validated" }) as Calage);
  const located = passages.map((p, i) => ({ ...p, calage: { ...calages[i] } }));
  const data = { marks, calages, register_revision: 3, stack_revision: 1 } as unknown as Reperage;
  changed({ register, data });
  const context = { data, register, frame: FRAME };
  const chains = numberRisers(chainRisers(located, register.levels, 50), context);
  const entries = (risers: RiserChain[]) => riserEntries(risers, { ...context, read: risers }).map((entry, i) => ({ c: risers[i], entry }));
  return { register, risers: entries(chains), renamed: (number: string | null) => ({ register, risers: entries(chains.map((c, i) => (i ? c : { ...c, number }))) }) };
}
type Proposed = Pick<ReturnType<typeof propose>, "register" | "risers">;
const told = ({ risers }: Proposed) =>
  risers.map(({ entry: { name, runs, levels, passages, blocked, questions } }) =>
    [`${name} ${levels} : ${riserMetres(runs)}`, passages.length && `${passages.length} à repérer`, blocked, ...questions].filter(Boolean).join(" · "));

/** What the rubric counts once a proposal is added. */
function added({ register, risers }: Proposed, at = 0) {
  const { c, entry } = risers[at];
  const written = withRiserRuns(register, riserHeights(c, entry));
  return {
    metres: registerQuantities(written, register.levels).lines.map((line) => line.length_m),
    runs: written.verticals.find((v) => v.nature + "." + v.number === entry.name)?.runs,
  };
}

describe("les colonnes ajoutées à une rubrique vide", () => {
  it("donne les numéros libres suivants aux colonnes comptées, aucun aux étiquettes seules", () => {
    const passages = [circle(0, 5, "ud"), circle(0, 7, "ud"), circle(0, 9, "u"), circle(0, 11, "ud", { nature: "EP" })];
    expect(propose(passages, [{ name: "EU.4", marks: { 2: 1 } }]).risers.map(({ entry }) => entry.name)).toEqual(["EU.5", "EU.6", "EP.1", "EU"]);
  });

  it("écrit les mètres montrés, jusqu’au plafond du dernier niveau traversé", () => {
    for (const passages of [COLUMN, COLUMN.slice(0, 2)])
      expect(added(propose(passages))).toMatchObject({ metres: [7], runs: [{ bottom: { level_id: "l0" }, top: { level_id: "l2" }, crosses_top_slab: true, typed_height_m: null }] });
    expect(added(propose(COLUMN.slice(0, 1))).metres).toEqual([3]);
  });

  it("montre au centimètre les mètres que la rubrique compte", () => {
    // Half a centimetre: each tronçon goes up, on its own.
    for (const height of [2.135, 2.805]) {
      const beside = propose([circle(0, 5, "ud"), circle(1, 5, "ud")], [], [0, height, null]);
      expect(riserMetres(beside.risers[0].entry.runs)).toBe(added(beside).metres[0]);
      expect(frenchMetres(riserMetres(beside.risers[0].entry.runs.slice(0, 1)))).toBe(height === 2.135 ? "2,14" : "2,81");
    }
  });

  it("garde la matière de chaque niveau quand la fonte continue en PVC", () => {
    const mixed = propose([COLUMN[0], { ...COLUMN[1], material: "PVC" }, { ...COLUMN[2], material: null }]);
    expect(told(mixed)).toEqual(["EU.1 SS1 → RDC : 3 · 1 à repérer", "EU.2 RDC → R+1 : 4 · 2 à repérer"]);
    expect([added(mixed), added(mixed, 1)]).toMatchObject([{ runs: [{ material: "FONTE" }] }, { runs: [{ material: "PVC" }] }]);
  });

  it("écrit la hauteur par défaut avec sa provenance", () => {
    expect(added(propose(COLUMN, [], UNKNOWN))).toMatchObject({
      metres: [7],
      runs: [{ typed_height_m: 7, extra_note: "3,50 m par niveau, par défaut", material: "FONTE", diameter: "DN 100" }],
    });
  });
});

describe("les colonnes devant une rubrique déjà remplie", () => {
  it.each([[undefined, 7], [UNKNOWN, 7]])("ajoute les niveaux qui manquent à une colonne confirmée d’abord sur un seul niveau", (altitudes, total) => {
    const first = added(propose(COLUMN.slice(0, 1), [], altitudes));
    const runs = first.runs!.map((own) => run(0, 1, { typed_height_m: own.typed_height_m, extra_note: own.extra_note || null }));
    const all = propose(COLUMN, [{ name: "EU.1", runs, marks: { 0: 5 } }], altitudes);
    expect(told(all)).toEqual([`EU.1 RDC → R+1 : ${altitudes ? 3.5 : 4} · 2 à repérer`]);
    expect(added(all).metres).toEqual([total]);
  });

  it("garde le tronçon du métreur, ajoute les autres niveaux à côté et demande quand la matière ou le diamètre diffère", () => {
    const own = run(0, 1, { material: "PVC HTA", diameter: "DN 125", crosses_top_slab: false, extra_note: "réservation" });
    const mixed = propose(COLUMN, [{ name: "EU.1", runs: [own], marks: { 0: 5.02 } }]);
    expect(told(mixed)).toEqual(["EU.1 RDC → R+1 : 4 · 2 à repérer · EU.1 est en PVC HTA DN 125 dans la rubrique."]);
    expect(added(mixed).runs).toMatchObject([
      { id: own.id, top: { level_id: "l1" }, material: "PVC HTA", diameter: "DN 125", crosses_top_slab: false, extra_note: "réservation" },
      { bottom: { level_id: "l1" }, top: { level_id: "l2" }, material: "FONTE", diameter: "DN 100" },
    ]);
    // « PVC » is « PVC HTA » in short, DN 10 is not DN 100.
    expect(told(propose(COLUMN, [{ name: "EU.1", runs: [run(0, 1, { material: "FONTE SMU" })], marks: { 0: 5 } }]))).toEqual(["EU.1 RDC → R+1 : 4 · 2 à repérer"]);
    expect(told(propose(COLUMN, [{ name: "EU.1", runs: [run(0, 1, { diameter: "DN 10" })], marks: { 0: 5 } }]))[0]).toMatch(/est en FONTE DN 10 dans/u);
  });

  it("reconnaît la colonne repérée à la main à moins de 50 cm, sans la compter deux fois", () => {
    const passages = [circle(0, 5, "ud"), circle(1, 5, "d")];
    for (const metres of [5.01, 5.2, 5.45])
      expect(told(propose(passages, [{ name: "EU.1", runs: [run(0, 1)], marks: { 0: metres, 1: metres } }]))).toEqual(["EU.1 SS1 → RDC : 0 · Déjà repérée"]);
  });

  it("demande quand le repère est un peu trop loin du cercle et n’en désigne aucun autre", () => {
    const passages = [circle(0, 5, "ud"), circle(1, 5, "d")], marked = (metres: number) => [{ name: "EU.1", runs: [run(0, 1)], marks: { 0: metres } }];
    for (const metres of [5.6, 7.9]) expect(told(propose(passages, marked(metres)))).toEqual([`EU.2 SS1 → RDC : 3 · 2 à repérer · ${mayBe("EU.1")}`]);
    expect(told(propose(passages, marked(5.6)).renamed("1")))
      .toEqual(["EU.1 SS1 → RDC : 0 · 1 à repérer · EU.1 est repérée à 0,60 m de ce cercle au SS1 : déplacez son repère ou changez le numéro."]);
    // Too far to be one pipe that shifts, or on the circle of another that crosses the level too.
    expect(told(propose(passages, marked(8.1)))).toEqual(["EU.2 SS1 → RDC : 3 · 2 à repérer"]);
    expect(told(propose([...passages, circle(0, 5.6, "ud")], marked(5.6)))[0]).toBe("EU.2 SS1 → RDC : 3 · 2 à repérer");
    // Whatever number that other one carries by now.
    expect(told(propose([...passages, circle(0, 5.6, "ud")], marked(5)).renamed("9"))[1]).toBe("EU.2 SS1 → RDC : 3 · 1 à repérer");
    // On a circle where a pipe only arrives or leaves: it may leave by this one, as far as the offset typed on it.
    expect(told(propose([...passages, circle(0, 5.6, "d")], marked(5.6)))[0]).toContain(mayBe("EU.1"));
    expect(told(propose(passages, [{ name: "EU.1", runs: [run(0, 1, { extra_length_m: 6 })], marks: { 0: 10.9 } }]))[0]).toContain(mayBe("EU.1"));
  });

  it("demande quand le repère voisin peut être celui d’une autre colonne : deux cercles, un autre diamètre, un autre réseau", () => {
    const ask = "Repère EU.1 à côté. Si c’est elle, donnez son numéro.";
    const marked = (over: Partial<StoredVerticalRun> = {}) => [{ name: "EU.1", runs: [run(0, 1, over)], marks: { 0: 5.2 } }];
    expect(told(propose([circle(0, 5, "ud"), circle(0, 5.35, "ud")], marked()))).toEqual([`EU.2 SS1 → RDC : 3 · 1 à repérer · ${ask}`, `EU.3 SS1 → RDC : 3 · 1 à repérer · ${ask}`]);
    const two = [...marked({ diameter: "DN 50" }), { name: "EU.2", runs: [run(0, 1, { diameter: "DN 50" })], marks: { 0: 4.8 } }];
    expect(told(propose([circle(0, 5, "ud")], two))).toEqual(["EU.3 SS1 → RDC : 3 · 1 à repérer · Repères EU.1, EU.2 à côté. Si c’est l’une d’elles, donnez son numéro."]);
    const thinner = propose([circle(0, 5, "ud")], marked({ diameter: "DN 50" }));
    expect(told(thinner)).toEqual([`EU.2 SS1 → RDC : 3 · 1 à repérer · ${ask}`]);
    // Given its number, it is that column: nothing is counted again.
    expect(told(thinner.renamed("1"))).toEqual(["EU.1 SS1 → RDC : 0 · Déjà repérée"]);
    expect(told(propose([circle(0, 5, "ud")], [{ name: "EV.1", runs: [run(0, 1)], marks: { 0: 5.2 } }])))
      .toEqual(["EU.1 SS1 → RDC : 3 · 1 à repérer · Repère EV.1 posé ici. Si c’est la même colonne, ne l’ajoutez pas : elle est déjà dans la rubrique."]);
    // The mark stands on its own circle: it says nothing of the pipe beside it.
    expect(told(propose([circle(0, 5, "ud"), circle(0, 5.2, "ud")], marked()))).toEqual(["EU.2 SS1 → RDC : 3 · 1 à repérer", "EU.1 SS1 → RDC : 0 · Déjà repérée"]);
  });

  it("demande quand une liaison du même réseau est saisie sans repère sur ces niveaux", () => {
    const typed = propose(COLUMN, [{ name: "EU.1", runs: [run(0, 2)] }, { name: "EP.1", runs: [run(0, 2)] }]);
    expect(told(typed)).toEqual(["EU.2 SS1 → R+1 : 7 · 3 à repérer · EU.1 peut déjà compter ces niveaux. Si c’est elle, donnez son numéro."]);
    expect(told(typed.renamed("1"))).toEqual(["EU.1 SS1 → R+1 : 0 · 3 à repérer"]);
    // Marked elsewhere on this level, or typed above it only: another column.
    expect(told(propose([circle(0, 5, "ud")], [{ name: "EU.1", runs: [run(0, 2)], marks: { 0: 9 } }, { name: "EU.2", runs: [run(1, 2)] }]))).toEqual(["EU.3 SS1 → RDC : 3 · 1 à repérer"]);
  });

  it("demande quand une colonne EU/EV est saisie sous un seul des deux réseaux, sans pouvoir en changer", () => {
    const both = COLUMN.map((passage) => ({ ...passage, nature: "EUV" })), leave = "Si c’est la même colonne, ne l’ajoutez pas : elle est déjà dans la rubrique.";
    for (const nature of ["EU", "EV"])
      expect(told(propose(both, [{ name: nature + ".1", runs: [run(0, 2)] }]))).toEqual([`EUV.1 SS1 → R+1 : 7 · 3 à repérer · ${nature}.1 peut déjà compter ces niveaux. ${leave}`]);
    expect(told(propose(COLUMN, [{ name: "EUV.1", runs: [run(0, 2)] }, { name: "EU.1", runs: [run(0, 2)] }])))
      .toEqual([`EU.2 SS1 → R+1 : 7 · 3 à repérer · ${mayBe("EU.1")} · EUV.1 peut déjà compter ces niveaux. ${leave}`]);
    // EU and EV are two pipes, and so is an EV column marked elsewhere on the level.
    expect(told(propose(COLUMN, [{ name: "EV.1", runs: [run(0, 2)] }]))).toEqual(["EU.1 SS1 → R+1 : 7 · 3 à repérer"]);
    expect(told(propose(both, [{ name: "EV.1", runs: [run(0, 2)], marks: { 0: 9 } }]))).toEqual(["EUV.1 SS1 → R+1 : 7 · 3 à repérer"]);
  });

  it("donne au cercle son propre repère, pas celui de la colonne voisine", () => {
    // EU.1 is marked on its circle below, then, where that circle is not drawn, 40 cm from the next column.
    const typed = [{ name: "EU.1", runs: [run(0, 2)], marks: { 0: 5, 1: 5.6 } }];
    const drawn = [circle(0, 5, "ud"), circle(0, 6, "ud"), circle(1, 6, "ud")];
    expect(propose(drawn, typed).risers.map(({ entry }) => entry.name)).toEqual(["EU.1", "EU.2"]);
  });

  it("demande aussi quand la colonne saisie n’est repérée qu’en bas et se décale plus haut, de peu ou de beaucoup", () => {
    const typed = [{ name: "EU.9", runs: [run(0, 2)], marks: { 0: 60 } }, { name: "EU.1", runs: [run(0, 2, { extra_length_m: 2 })], marks: { 0: 5 } }];
    for (const shift of [0.3, 0.6, 2, 8]) {
      const shifted = [circle(0, 5, "ud"), circle(1, 5 + shift, "ud"), circle(2, 5 + shift, "d")];
      const beside = propose(shifted, typed);
      expect(told(beside)).toEqual(["EU.1 SS1 → RDC : 0 · Déjà repérée", "EU.10 RDC → R+1 : 4 · 2 à repérer · EU.1, EU.9 peuvent déjà compter ces niveaux. Si c’est l’une d’elles, donnez son numéro."]);
    }
    // The circle where the pipe arrives before it shifts changes nothing: only the other one crosses that level.
    for (const shift of [0.6, 2, 8]) {
      const drawn = [circle(0, 5, "ud"), circle(1, 5, "d"), circle(1, 5 + shift, "ud"), circle(2, 5 + shift, "d")];
      const asked = `EU.2 RDC → R+1 : 4 · 2 à repérer · ${mayBe("EU.1")}`, once = { name: "EU.1", runs: [run(0, 2)] };
      expect(told(propose(drawn, [{ ...once, marks: { 0: 5 } }]))).toEqual(["EU.1 SS1 → RDC : 0 · 1 à repérer", asked]);
      // Nor does the mark its confirmation adds there.
      expect(told(propose(drawn, [{ ...once, marks: { 0: 5, 1: 5 } }]))).toEqual(["EU.1 SS1 → RDC : 0 · Déjà repérée", asked]);
    }
    // A column that starts beside its mark, or beside its own circles higher up, is another one.
    expect(told(propose([circle(0, 9, "ud"), circle(1, 9, "ud")], typed.slice(1)))).toEqual(["EU.2 SS1 → R+1 : 7 · 2 à repérer"]);
    expect(told(propose([...COLUMN, circle(1, 9, "ud")], typed.slice(1)))).toEqual(["EU.1 SS1 → R+1 : 0 · 2 à repérer", "EU.2 RDC → R+1 : 4 · 1 à repérer"]);
    // Its number typed on another column by mistake says nothing of where it stands.
    const mistaken = propose([circle(0, 12, "ud"), circle(1, 12, "ud"), circle(0, 5, "ud"), circle(1, 7, "ud")], typed.slice(1)).renamed("1");
    expect(told(mistaken)[0]).toContain("EU.1 est repérée à");
    expect(told(mistaken)[2]).toContain("EU.1 peut déjà compter ces niveaux.");
  });

  it("demande quand la colonne saisie est repérée là où elle repart, et la reconnaît sous son numéro", () => {
    for (const shift of [0.6, 1.5, 8]) {
      const drawn = [circle(0, 5, "ud"), circle(1, 5, "d"), circle(1, 5 + shift, "u"), circle(2, 5 + shift, "ud")];
      const beside = propose(drawn, [{ name: "EU.1", runs: [run(0, 3)], marks: { 1: 5 + shift } }], [97, 100, 104, 107]);
      expect(told(beside)[0]).toBe(`EU.2 SS1 → RDC : 3 · 2 à repérer · ${mayBe("EU.1")}`);
      // Its mark on the way out says where it is on that level: the one below is left to place.
      expect(told(beside.renamed("1"))[0]).toBe("EU.1 SS1 → RDC : 0 · 1 à repérer" + (shift === 8 ? " · EU.1 est repérée à 8,00 m de ce cercle au RDC : déplacez son repère ou changez le numéro." : ""));
    }
  });

  it("ne demande rien quand la colonne est déjà repérée à un niveau où passe l’autre liaison", () => {
    const known = { name: "EU.1", runs: [run(0, 1)], marks: { 0: 5 } }, storey = [circle(1, 5, "ud")];
    for (const marks of [{ 0: 25 }, undefined])
      expect(told(propose(storey, [known, { name: "EU.4", runs: [run(0, 2)], marks }]))).toEqual(["EU.1 RDC → R+1 : 4 · 1 à repérer"]);
    // Typed above it only, or without a level, or the only one to count that level, the other may be this column.
    expect(told(propose([circle(0, 5, "ud")], [{ name: "EU.1", marks: { 0: 5 } }, { name: "EU.4", runs: [run(0, 2)] }]))).toEqual([`EU.1 SS1 → RDC : 3 · ${mayBe("EU.4")}`]);
    expect(told(propose(storey, [known, { name: "EU.4", runs: [run(1, 2)] }]))).toEqual([`EU.1 RDC → R+1 : 4 · 1 à repérer · ${mayBe("EU.4")}`]);
    const nowhere = { bottom_level_id: null, bottom_level_label: null, top_level_id: null, top_level_label: null };
    expect(told(propose(storey, [known, { name: "EU.4", runs: [run(0, 2, { ...nowhere, typed_height_m: 7 })] }]))).toEqual([`EU.1 RDC → R+1 : 4 · 1 à repérer · ${mayBe("EU.4")}`]);
    // A tronçon left blank has no metre to count twice.
    expect(told(propose(COLUMN, [{ name: "EU.4", runs: [run(0, 2, nowhere)] }]))).toEqual(["EU.5 SS1 → R+1 : 7 · 3 à repérer"]);
  });

  it("ajoute les niveaux manquants de part et d’autre d’un tronçon déjà saisi", () => {
    const four = [97, 100, 104, 107], tall = [0, 1, 2].map((rank) => circle(rank, 5, "ud"));
    const around = propose(tall, [{ name: "EU.1", runs: [run(1, 2)], marks: { 1: 5 } }], four);
    expect(told(around)).toEqual(["EU.1 SS1 → RDC, R+1 → R+2 : 6 · 1 à repérer"]);
    expect(added(around)).toMatchObject({ metres: [10], runs: [{ bottom: { level_id: "l0" } }, { id: "r12" }, { bottom: { level_id: "l2" }, top: { level_id: "l3" } }] });
  });

  it("refuse un repère posé ailleurs et un repère d’un autre réseau au même endroit", () => {
    expect(told(propose(COLUMN, [{ name: "EU.1", marks: { 0: 9 } }]).renamed("1"))[0]).toContain("EU.1 est repérée à");
    expect(told(propose([circle(0, 7, "d")], [{ name: "EU.1", marks: { 0: 5 } }]).renamed("1"))[0]).toContain("EU.1 est repérée à 2,00 m de ce cercle au SS1");
    expect(told(propose(COLUMN, [{ name: "EV.1", marks: { 1: 5 } }]))[0]).toContain("EV.1 est déjà repérée à cet endroit au RDC.");
  });

  it("attend un numéro pour ajouter des mètres, pas pour poser un repère", () => {
    const cleared = propose(COLUMN).renamed(null);
    expect(told(cleared)).toEqual(["EU SS1 → R+1 : 7 · 3 à repérer · Donnez-lui un numéro."]);
    expect(riserHeights(cleared.risers[0].c, cleared.risers[0].entry)).toEqual([]);
    expect(told(propose([circle(0, 5, "d")]))).toEqual(["EU SS1 : 0 · 1 à repérer"]);
  });

  it("ne garde qu’une des deux colonnes lues au même endroit", () => {
    const { risers } = propose([circle(0, 5, "ud"), circle(0, 5.02, "ud", { nature: "EV" }), circle(0, 9, "ud")]);
    const spots = sharedSpots(risers.map(({ entry }) => entry), FRAME);
    expect([...spots].map(([second, first]) => [second.name, first.name])).toEqual([["EV.1", "EU.1"]]);
  });

  it("refuse une lecture dépassée : la rubrique, les niveaux ou le calage ont changé", () => {
    const changes: ((affaire: { register: StoredVerticalRegister; data: Reperage }) => void)[] = [
      ({ register }) => (register.revision += 1),
      ({ register }) => (register.stack_revision += 1),
      ({ data }) => (data.calages[1].revision += 1),
      ({ data }) => (data.calages[1].review = true),
    ];
    for (const change of changes) expect(told(propose(COLUMN, [], undefined, change))[0]).toContain("Le repérage a changé : relancez la détection.");
  });
});

describe("une liaison que la rubrique ne compte pas jusqu’au bout", () => {
  const complete = "EU.1 est à compléter dans la rubrique : niveau, hauteur ou tracé.";
  const column = [0, 1, 2].map((rank) => circle(rank, 5, "ud"));
  const beside = (runs: StoredVerticalRun[], altitudes?: readonly (number | null)[]) => propose(column, [{ name: "EU.1", runs, marks: { 0: 5, 1: 5, 2: 5 } }], altitudes);
  const last = (rank: number) => run(rank, rank, { top_level_id: null, top_level_label: null, typed_height_m: 3.5, extra_note: DEFAULT_HEIGHT_NOTE });

  it("reconnaît le dernier niveau écrit jusqu’à son plafond, et demande quand un niveau est venu au-dessus", () => {
    expect(told(beside([run(0, 2), last(2)]))).toEqual(["EU.1 SS1 → R+1 inclus : 0 · Déjà repérée"]);
    expect(told(beside([run(0, 1), last(1)]))).toEqual(["EU.1 SS1 → R+1 inclus : 0 · EU.1 : 3,50 m saisis sans niveau haut. Choisissez-le dans la rubrique."]);
  });

  it("demande si la hauteur saisie jusqu’au dernier niveau le comprend déjà", () => {
    const whole = (top: number | null, over: Partial<StoredVerticalRun> = {}) =>
      beside([run(0, 2, { typed_height_m: 10.5, ...(top === null && { top_level_id: null, top_level_label: null }), ...over })], UNKNOWN);
    expect(told(whole(null))).toEqual(["EU.1 SS1 → R+1 inclus : 0 · EU.1 : 10,50 m saisis sans niveau haut. Choisissez-le dans la rubrique."]);
    expect(told(whole(2))).toEqual(["EU.1 R+1 : 3.5 · Les 10,50 m saisis pour EU.1 comprennent-ils déjà R+1 ?"]);
    // The same question when it is typed under another number.
    const other = (over: Partial<StoredVerticalRun>) => propose(column.slice(2), [{ name: "EU.1", runs: [run(0, 2, { typed_height_m: 10.5, ...over })] }], UNKNOWN);
    expect(told(other({}))).toEqual([`EU.2 R+1 : 3.5 · 1 à repérer · ${mayBe("EU.1")}`]);
    expect(told(other({ typed_height_m: 7, extra_note: DEFAULT_HEIGHT_NOTE }))).toEqual(["EU.2 R+1 : 3.5 · 1 à repérer"]);
    // The default the confirmation wrote stops at that floor.
    expect(told(whole(2, { typed_height_m: 7, extra_note: DEFAULT_HEIGHT_NOTE }))).toEqual(["EU.1 R+1 : 3.5"]);
  });

  it("demande quand un niveau est venu au milieu d’une hauteur écrite par défaut, pas d’une hauteur saisie", () => {
    const typed = (typed_height_m: number, extra_note: string | null) => beside([run(0, 2, { typed_height_m, extra_note }), last(2)], UNKNOWN);
    expect(told(typed(3.5, DEFAULT_HEIGHT_NOTE))).toEqual(["EU.1 SS1 → R+1 inclus : 0 · EU.1 : 3,50 m par défaut pour 2 niveaux. Corrigez la hauteur ou son motif dans la rubrique."]);
    for (const [height, note] of [[7, DEFAULT_HEIGHT_NOTE], [6.2, DEFAULT_HEIGHT_NOTE], [3.5, null]] as const)
      expect(told(typed(height, note))).toEqual(["EU.1 SS1 → R+1 inclus : 0 · Déjà repérée"]);
  });

  it("demande quand un tronçon n’a pas de hauteur, a perdu un niveau ou n’en a pas", () => {
    expect(told(beside([run(0, 2), last(2)], UNKNOWN))[0]).toContain(complete);
    expect(told(beside([run(0, 2, { top_level_id: null }), last(2)]))[0]).toContain(complete);
    expect(told(beside([run(0, 1, { bottom_level_id: null, bottom_level_label: null, top_level_id: null, top_level_label: null })]))[0]).toContain(complete);
    // A blank tronçon beside those that count takes nothing away.
    expect(told(beside([run(0, 2), last(2), run(0, 1, { bottom_level_id: null, bottom_level_label: null, top_level_id: null, top_level_label: null })]))[0]).toContain("Déjà repérée");
  });

  it("n’ajoute rien à un tracé que les niveaux ont rendu impossible, ni à une liaison d’un autre bâtiment", () => {
    expect(told(beside([run(1, 2, { position: 0 }), run(0, 1, { position: 1 })]))[0]).toContain(complete);
    const other = propose(COLUMN, [{ name: "EU.1", runs: [run(0, 1, { bottom_level_id: "b0", top_level_id: "b1" })] }], undefined, ({ register }) =>
      register.levels.push(...stack().slice(0, 2).map((level) => ({ ...level, id: "b" + level.rank, building: "B" }))));
    // Same number, other building: neither this column nor a double of it.
    expect(told(other)).toEqual(["EU.2 SS1 → R+1 : 7 · 3 à repérer"]);
    expect(told(other.renamed("1"))[0]).toContain("EU.1 est dans un autre bâtiment.");
  });
});
