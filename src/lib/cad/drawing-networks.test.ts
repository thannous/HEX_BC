import { describe, expect, it } from "vitest";

import { cadNetworks, runLayerOf, type CadRun } from "./drawing-networks";
import { readDxf } from "./dxf";
import { arc, circle, dxfBytes, insert, layer, line, lwpolyline, type DxfFixture, type DxfRecord } from "./dxf.test-utils";

const drawing = (layers: string[], entities: DxfRecord[], more: DxfFixture = {}) => readDxf(dxfBytes({ layers: layers.map((name) => layer(name)), entities, ...more }));
const read = (...from: Parameters<typeof drawing>) => cadNetworks(drawing(...from)).runs.map((run: CadRun) => ({ ...run, length: Math.round(run.length * 1000) / 1000 }));

/** The two edges of a run, in millimetres: from one point to another, as wide as `size`. */
function edges(on: string, [x0, y0]: number[], [x1, y1]: number[], size: number): DxfRecord[] {
  const length = Math.hypot(x1 - x0, y1 - y0), nx = (-(y1 - y0) / length) * (size / 2), ny = ((x1 - x0) / length) * (size / 2);
  return [line(on, x0 + nx, y0 + ny, x1 + nx, y1 + ny), line(on, x1 - nx, y1 - ny, x0 - nx, y0 - ny)];
}

describe("runLayerOf", () => {
  it("reads the network after the word that names the run, glued to it or not", () => {
    expect(runLayerOf("MEP-CVC-Canalisation-Eaux glacées")).toEqual({ kind: "tube", network: "Eaux glacées", flexible: false, size: null });
    expect(runLayerOf("MEP-CVC-CanalisationEaux glacées")).toMatchObject({ network: "Eaux glacées" });
    expect(runLayerOf("CVC_Gaine flexible_SOUFFLAGE")).toEqual({ kind: "duct", network: "SOUFFLAGE", flexible: true, size: null });
    expect(runLayerOf("Fond$0$PVC - Tuyau EU DN100")).toMatchObject({ kind: "tube", network: "EU DN100", size: 100 });
  });

  it("knows a network by its code when no word names a run, and leaves out what is not one", () => {
    expect(runLayerOf("PLB_EFS")).toMatchObject({ kind: "tube", network: "EF" });
    expect(runLayerOf("PLB_EAU FROIDE")).toMatchObject({ kind: "tube", network: "EF" });
    expect(runLayerOf("CVC_CHF_ALLER")).toMatchObject({ kind: "tube", network: "HW-S" });
    expect(runLayerOf("CVC_EXTRACTION")).toMatchObject({ kind: "duct", network: "AEX" });
    for (const name of ["Raccords de canalisation-EFS", "PLB_EFS_TEXTE", "Isolation des gaines-AS", "Gaines techniques", "ARCHI-MURS", "Mobilier",
      "CVC_CH_PLAFOND RAYONNANT", "CVC_CHF_RADIATEURS", "FLECHES EAUX USEES", "CVC_GRILLE_CH"]) expect(runLayerOf(name)).toBeNull();
  });
});

describe("cadNetworks", () => {
  it("counts a run once by its two edges, at the width they are apart", () => {
    expect(read(["Canalisation-EFS"], [...edges("Canalisation-EFS", [0, 0], [6000, 0], 26.9), ...edges("Canalisation-EFS", [6000, 500], [6000, 4500], 42.4)])).toEqual([
      { kind: "tube", network: "EFS", flexible: false, size: 26.9, length: 6 },
      { kind: "tube", network: "EFS", flexible: false, size: 42.4, length: 4 },
    ]);
  });

  it("does not add the axis of a run, on a layer of its own or on that of its edges", () => {
    const pipe = edges("Canalisation-EFS", [0, 0], [6000, 3000], 42.4);
    const length = Math.round(Math.hypot(6000, 3000)) / 1000;
    expect(read(["Canalisation-EFS", "CanalisationEFS"], [...pipe, line("CanalisationEFS", 0, 0, 6000, 3000)])).toMatchObject([{ size: 42.4, length }]);
    expect(read(["Canalisation-EFS"], [...pipe, line("Canalisation-EFS", 0, 0, 6000, 3000)])).toMatchObject([{ size: 42.4, length }]);
  });

  it("tells the tubes of a bundle from the spaces between them", () => {
    const on = "Canalisation-Glycol";
    // Tubes of 28 mm, 20 mm apart: the space is smaller than the tubes.
    expect(read([on], [0, 48, 96].flatMap((y) => edges(on, [0, y], [5000, y], 28)))).toEqual([{ kind: "tube", network: "Glycol", flexible: false, size: 28, length: 15 }]);
  });

  it("does not count twice a line drawn twice, or in pieces", () => {
    const [top, bottom] = edges("Canalisation-EFS", [0, 0], [6000, 0], 42.4);
    expect(read(["Canalisation-EFS"], [top, top, line("Canalisation-EFS", 0, -21.2, 2500, -21.2), line("Canalisation-EFS", 2000, -21.2, 6000, -21.2), bottom])).toMatchObject([{ size: 42.4, length: 6 }]);
  });

  it("measures as it is drawn a network of single lines, its bends with it", () => {
    expect(read(["EU"], [lwpolyline("EU", [[0, 0], [3000, 0], [3000, 2000]]), arc("EU", 0, 1000, 1000, 180, 270)])).toEqual([
      { kind: "tube", network: "EU", flexible: false, size: null, length: 6.571 },
    ]);
  });

  it("takes the size of single lines from the name of their layer", () => {
    expect(read(["Tuyau EU Ø100"], [line("Tuyau EU Ø100", 0, 0, 3000, 0)])).toMatchObject([{ size: 100, length: 3 }]);
  });

  it("does not take the space between two single pipes for the size their layer announces", () => {
    expect(read(["Tuyau EU DN100"], [line("Tuyau EU DN100", 0, 0, 6000, 0), line("Tuyau EU DN100", 0, 200, 6000, 200)])).toMatchObject([{ size: 100, length: 12 }]);
    expect(read(["Tuyau EU DN100"], [0, 200, 400].map((y) => line("Tuyau EU DN100", 0, y, 6000, y)))).toMatchObject([{ size: 100, length: 18 }]);
    expect(read(["Tuyau EU DN100"], [...edges("Tuyau EU DN100", [0, 0], [6000, 0], 114.3), line("Tuyau EU DN100", 0, 0, 6000, 0)])).toMatchObject([{ size: 114.3, length: 6 }]);
    expect(read(["Tuyau EU DN100"], edges("Tuyau EU DN100", [0, 0], [6000, 0], 114.3))).toMatchObject([{ size: 114.3, length: 6 }]);
  });

  it("keeps the runs drawn by one line among those drawn by their edges, not the short ends", () => {
    const plan = (on: string) => [...edges(on, [0, 0], [6000, 0], 114.3), line(on, 0, 5000, 6000, 5000), line(on, 6000, -57.15, 6000, 57.15)];
    expect(read(["Tuyau EU DN100"], plan("Tuyau EU DN100"))).toMatchObject([{ size: 100, length: 6 }, { size: 114.3, length: 6 }]);
    expect(read(["Tuyau EU"], plan("Tuyau EU"))).toMatchObject([{ size: 114.3, length: 6 }, { size: null, length: 6 }]);
    // Two edges, then one line on from them.
    expect(read(["Tuyau EU DN100"], [line("Tuyau EU DN100", 0, 0, 10000, 0), line("Tuyau EU DN100", 0, 114.3, 6000, 114.3)])).toMatchObject([{ size: 100, length: 4 }, { size: 114.3, length: 6 }]);
    const duct = "Gaine-Désenfumage";
    expect(read([duct], [...edges(duct, [0, 0], [6000, 0], 1100), line(duct, 6000, -550, 6000, 550)])).toMatchObject([{ size: 1100, length: 6 }]);
  });

  it("counts edges once where the runs drawn by one line are the longest", () => {
    const plan = (on: string) => [...edges(on, [0, 0], [6000, 0], 114.3), line(on, 0, 5000, 30000, 5000)];
    expect(read(["Tuyau EU DN100"], plan("Tuyau EU DN100"))).toMatchObject([{ size: 100, length: 30 }, { size: 114.3, length: 6 }]);
    expect(read(["Tuyau EU"], plan("Tuyau EU"))).toMatchObject([{ size: 114.3, length: 6 }, { size: null, length: 30 }]);
    expect(read(["Gaine-Soufflage"], [...edges("Gaine-Soufflage", [0, 0], [6000, 0], 400), line("Gaine-Soufflage", 0, 5000, 30000, 5000)])).toMatchObject([{ size: 400, length: 6 }, { size: null, length: 30 }]);
    expect(read(["Tuyau EU"], [...plan("Tuyau EU"), line("Tuyau EU", 0, 0, 6000, 0)])).toMatchObject([{ size: 114.3, length: 6 }, { size: null, length: 30 }]);
    // 200 mm apart, two pipes as well as two edges.
    expect(read(["Tuyau EU"], [0, 200, 5000].map((y) => line("Tuyau EU", 0, y, y > 200 ? 30000 : 6000, y)))).toMatchObject([{ size: null, length: 42 }]);
  });

  it("measures a network of bends alone", () => {
    expect(read(["Canalisation-EU"], [arc("Canalisation-EU", 0, 0, 5000, 0, 180)])).toMatchObject([{ network: "EU", size: null, length: 15.708 }]);
  });

  it("leaves out a layer that only marks risers where the others draw their edges and their axis", () => {
    const layers = ["Canalisation-EFS", "CanalisationEFS", "CanalisationEP"];
    expect(read(layers, [...edges("Canalisation-EFS", [0, 0], [6000, 0], 42.4), line("CanalisationEFS", 0, 0, 6000, 0), line("CanalisationEP", 0, 900, 90, 990), line("CanalisationEP", 0, 990, 90, 900)]))
      .toMatchObject([{ network: "EFS", length: 6 }]);
  });

  it("keeps a network drawn by single lines beside one drawn by its edges and its axis", () => {
    const layers = ["Canalisation-EFS", "CanalisationEFS", "Canalisation-EU"];
    expect(read(layers, [...edges("Canalisation-EFS", [0, 0], [6000, 0], 42.4), line("CanalisationEFS", 0, 0, 6000, 0), line("Canalisation-EU", 0, 3000, 10000, 3000)]))
      .toMatchObject([{ network: "EFS", length: 6 }, { network: "EU", size: null, length: 10 }]);
  });

  it("does not take the drawing of a component for a run, nor a hidden layer", () => {
    const blocks = [{ name: "VANNE", entities: [line("EFS", 0, 0, 300, 0), circle("EFS", 0, 0, 40)] }];
    const plan = drawing(["EFS", "EU"], [line("EFS", 0, 0, 2000, 0), line("EU", 0, 500, 1000, 500), insert("EFS", "VANNE", 500, 0)], { blocks });
    expect(cadNetworks(plan).runs.map(({ network, length }) => [network, length])).toEqual([["EF", 2], ["EU", 1]]);
    expect(cadNetworks(plan, { shown: plan.layers.map(({ name }) => name === "EFS") }).runs.map(({ network }) => network)).toEqual(["EF"]);
  });

  it("measures nothing before the unit is known", () => {
    const plan = drawing(["EFS"], [line("EFS", 0, 0, 2000, 0)], { header: [[9, "$ACADVER"], [1, "AC1027"]] });
    expect(cadNetworks(plan).runs).toEqual([]);
    expect(cadNetworks(plan, { metresPerUnit: 0.001 }).runs).toMatchObject([{ length: 2 }]);
  });
});
