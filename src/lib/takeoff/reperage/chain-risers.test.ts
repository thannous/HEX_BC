import { describe, expect, it } from "vitest";
import type { LocatedPassage } from "./chain-passages";
import { chainRisers, heightSource, riserMetres, riserSpec } from "./chain-risers";
import { circle, stack } from "./risers.test-fixtures";

const chain = (passages: LocatedPassage[], altitudes?: readonly (number | null)[]) => chainRisers(passages, stack(altitudes), 50);
const told = (chains: ReturnType<typeof chain>) =>
  chains.map((c) => `${c.passages.map((p) => p.level.level).join(" ")} : ${riserMetres(c.runs)}${c.doubt ? " " + c.doubt : ""}`);

describe("chainRisers", () => {
  it("compte une fois le cercle que deux feuilles d’un niveau montrent, chacune avec une étiquette", () => {
    expect(told(chain([circle(0, 5, "u", {}, "a"), circle(0, 5.03, "d", {}, "b")]))).toEqual(["SS1 : 3"]);
    expect(told(chain([circle(0, 5, "ud", {}, "a"), circle(0, 5.03, "ud", {}, "b")]))).toEqual(["SS1 : 3"]);
    // Sheets aligned by hand, twenty centimetres apart; a second pipe that the other sheet cuts off is kept.
    expect(told(chain([circle(0, 5, "ud", {}, "a"), circle(0, 5.2, "ud", {}, "b"), circle(0, 5.35, "ud", {}, "b")]))).toEqual(["SS1 : 3", "SS1 : 3"]);
    // Two pipes of one sheet, side by side, stay two.
    expect(told(chain([circle(0, 5, "ud"), circle(0, 5.05, "ud")]))).toEqual(["SS1 : 3", "SS1 : 3"]);
  });

  it("suit la colonne d’un niveau à l’autre et la finit au niveau où elle arrive, sans le compter", () => {
    const [column, ...others] = chain([circle(2, 5.01, "d"), circle(0, 5, "ud"), circle(1, 5.02, "ud")]);
    expect(others).toEqual([]);
    expect(told([column])).toEqual(["SS1 RDC R+1 : 7"]);
    expect(column.runs).toMatchObject([{ bottom: { level: "SS1" }, top: { level: "R+1" }, typed_height_m: null }]);
    expect(heightSource(column.runs)).toBe("altitudes des niveaux");
  });

  it("ne relie ni deux réseaux, ni deux diamètres, ni deux cercles écartés", () => {
    for (const other of [circle(1, 5, "ud", { nature: "EP" }), circle(1, 5, "ud", { diameter: "DN 125" }), circle(1, 5.1, "ud")])
      expect(told(chain([circle(0, 5, "ud"), other]))).toEqual(["SS1 : 3", "RDC : 4"]);
  });

  it("coupe la colonne là où sa matière change, et garde celle que ses niveaux disent", () => {
    const chains = chain([circle(0, 5, "ud", { material: null }), circle(1, 5, "ud"), circle(2, 5, "ud", { material: "PVC" }), circle(1, 9, "ud", { material: null }), circle(2, 9, "d", { material: "PVC" })]);
    expect(told(chains)).toEqual(["SS1 RDC : 7", "RDC R+1 : 4", "R+1 : 3.5"]);
    // A pipe that only arrives in PVC says nothing of the level below.
    expect(chains.map((c) => riserSpec(c).material)).toEqual(["FONTE", null, "PVC"]);
    // Two sheets of a level: one names the material, the other has no room for it.
    expect(chain([circle(0, 5, "u", { material: null }, "a"), circle(0, 5.03, "d", {}, "b")]).map((c) => riserSpec(c).material)).toEqual(["FONTE"]);
  });

  it("ne relie pas les niveaux sans l’échelle du cadre, et compte chacun", () => {
    expect(told(chainRisers([circle(0, 0, "ud"), circle(1, 0, "ud")], stack(), null))).toEqual(["SS1 : 3", "RDC : 4"]);
  });

  it("compte le niveau d’une colonne qui se décale : elle arrive par un cercle, repart par son voisin", () => {
    const chains = chain([circle(0, 5, "ud"), circle(1, 5, "d"), circle(1, 5.3, "u"), circle(2, 5.3, "d")]);
    expect(told(chains)).toEqual(["SS1 RDC R+1 : 7"]);
    expect(chains[0].passages[1]).toMatchObject({ up: true, down: true });
    expect(told(chain([circle(1, 5, "d"), circle(1, 5.6, "u")]))).toEqual(["RDC : 0 une seule étiquette", "RDC : 0 une seule étiquette"]);
  });

  it("met à vérifier le niveau dont le voisin prouve l’étiquette manquante, et ne compte pas une étiquette seule", () => {
    expect(told(chain([circle(0, 5, "ud"), circle(1, 5, "u"), circle(2, 9, "d")]))).toEqual([
      "SS1 RDC : 7 étiquette manquante au RDC",
      "R+1 : 0 une seule étiquette",
    ]);
    // From the ceiling of one level to the floor of the next: a crossing of the slab, no level's height.
    expect(told(chain([circle(0, 5, "u"), circle(1, 5, "d")]))).toEqual(["SS1 : 0 une seule étiquette", "RDC : 0 une seule étiquette"]);
  });

  it("prend 3,50 m pour le dernier niveau et là où une altitude manque, et le dit", () => {
    const column = [circle(0, 5, "ud"), circle(1, 5, "ud"), circle(2, 5, "ud")];
    const [last] = chain(column);
    expect(last.runs.map((run) => [run.bottom.level, run.top?.level ?? null, run.typed_height_m])).toEqual([
      ["SS1", "R+1", null],
      ["R+1", null, 3.5],
    ]);
    expect(riserMetres(last.runs)).toBe(10.5);
    expect(heightSource(last.runs)).toBe("altitudes et 3,50 m par défaut");
    const [unknown] = chain(column, [null, null, null]);
    expect(unknown.runs.map((run) => [run.bottom.level, run.top?.level ?? null, run.typed_height_m])).toEqual([
      ["SS1", "R+1", 7],
      ["R+1", null, 3.5],
    ]);
    expect(heightSource(unknown.runs)).toBe("3,50 m par niveau, par défaut");
  });

  it("mesure d’un bout à l’autre par-dessus une altitude inconnue, et ne suit pas une altitude qui redescend", () => {
    const column = [circle(0, 5, "ud"), circle(1, 5, "ud"), circle(2, 5, "d")];
    const heights = (...altitudes: (number | null)[]) => chain(column, altitudes)[0].runs.map((run) => [run.bottom.level, run.top?.level, run.typed_height_m]);
    expect(heights(0, null, 6)).toEqual([["SS1", "R+1", null]]);
    expect(told(chain(column, [0, null, 6]))).toEqual(["SS1 RDC R+1 : 6"]);
    expect(heights(null, 3, 6)).toEqual([["SS1", "RDC", 3.5], ["RDC", "R+1", null]]);
    expect(heights(0, 3, 0.6)).toEqual([["SS1", "RDC", null], ["RDC", "R+1", 3.5]]);
    // The riser stops before the next known floor: nothing tells its height.
    expect(told(chain(column.slice(0, 1), [0, null, 6]))).toEqual(["SS1 : 3.5"]);
  });
});
