import { describe, expect, it } from "vitest";

import {
  blockCrops, blockLabels, blockPromptSentence, blockSourceKey, blockTiles, centredSquare, droppedOutside, schematicTargets,
} from "./count-mark-blocks";
import {
  acceptedLetter, clearBorderInk, loneBarLetter, recolourToBlack, schematicLetterCrop, typeWordLetter,
} from "./count-mark-label-ocr-child.mjs";

const text = (str: string, x: number, y: number, extra: Partial<{ width: number; height: number; angle: number }> = {}) =>
  ({ str, x, y, width: 90, height: 24, angle: 0, ...extra });

describe("the sanitary blocks named on a plan", () => {
  it("reads « TYPE: X » and « TYPE X » lines, a little askew included, and nothing else", () => {
    const labels = blockLabels([
      text("TYPE: H", 100, 224), text("TYPE M", 400, 524, { angle: -0.0095 }), text("type: d", 700, 124),
      text("TYPE: AB", 900, 124), text("Schéma TYPE: E", 100, 724), text("TYPE: T", 300, 900, { angle: Math.PI / 2 }),
    ]);
    expect(labels).toEqual([
      { letter: "H", x: 145, y: 212, height: 24 },
      { letter: "M", x: 445, y: 512, height: 24 },
      { letter: "D", x: 745, y: 112, height: 24 },
    ]);
  });

  it("leaves out a label inside a schematic's image or where the legend is", () => {
    const texts = [text("TYPE: H", 100, 224), text("TYPE: H", 1000, 224), text("TYPE: H", 2000, 224)];
    const labels = blockLabels(texts, { exclude: [{ x0: 950, y0: 150, x1: 1200, y1: 300 }], keep: ({ x }) => x < 1500 });
    expect(labels.map(({ x }) => x)).toEqual([145]);
  });
});

describe("the schematics that carry a poste's labels", () => {
  const schematics = [
    { box: { x0: 0, y0: 0, x1: 100, y1: 100 }, letter: "H" },
    { box: { x0: 200, y0: 0, x1: 300, y1: 100 }, letter: "I" },
    { box: { x0: 400, y0: 0, x1: 500, y1: 100 }, letter: null },
    { box: { x0: 600, y0: 0, x1: 700, y1: 100 }, letter: "T" },
  ];

  it("names each lettered schematic holding a label, with the observation most of its labels belong to", () => {
    const targets = schematicTargets(schematics, [
      { x: 10, y: 10, observation: 3 }, { x: 20, y: 20, observation: 1 }, { x: 30, y: 30, observation: 1 },
      { x: 250, y: 50, observation: 2 }, { x: 450, y: 50, observation: 4 },
    ]);
    expect([...targets]).toEqual([["H", 1], ["I", 2]]);
  });

  it("keeps no observation when several cite the schematic's labels as often", () => {
    const tie = [{ x: 10, y: 10, observation: 1 }, { x: 10, y: 10, observation: 2 }, { x: 10, y: 10, observation: 3 }];
    expect(schematicTargets(schematics, tie).get("H")).toBeNull();
  });

  it("reads a block's image whose render left out only schematics standing elsewhere", () => {
    const crop = { x0: 100, y0: 100, x1: 400, y1: 400 };
    const rasters = [{ x0: 500, y0: 0, x1: 700, y1: 200 }, { x0: 0, y0: 500, x1: 200, y1: 700 }];
    expect(droppedOutside(2, crop, rasters)).toBe(true);
    expect(droppedOutside(3, crop, rasters)).toBe(false);
    expect(droppedOutside(1, crop, [...rasters, { x0: 350, y0: 350, x1: 600, y1: 600 }])).toBe(false);
    expect(droppedOutside(1, crop, [])).toBe(false);
  });

  it("keeps no observation for a letter whose schematics point at different ones", () => {
    const twice = [...schematics, { box: { x0: 800, y0: 0, x1: 900, y1: 100 }, letter: "H" }];
    expect(schematicTargets(twice, [{ x: 10, y: 10, observation: 1 }, { x: 850, y: 50, observation: 2 }]).get("H")).toBeNull();
  });
});

describe("the images read around the blocks", () => {
  const page = { width: 5000, height: 2400 };

  it("centres a square of thirty label heights on each block, moved inside the page", () => {
    expect(centredSquare(1000, 1000, 720, page)).toEqual({ x0: 640, y0: 640, x1: 1360, y1: 1360 });
    expect(centredSquare(100, 2350, 720, page)).toEqual({ x0: 0, y0: 1680, x1: 720, y1: 2400 });
    expect(centredSquare(100, 100, 3000, page)).toEqual({ x0: 0, y0: 0, x1: 3000, y1: 2400 });
  });

  it("reads only the cited letters, merges crops overlapping by more than half, and keeps their observation when shared", () => {
    const labels = [
      { letter: "H", x: 1000, y: 1000, height: 24 }, { letter: "I", x: 1200, y: 1100, height: 24 },
      { letter: "D", x: 3000, y: 1000, height: 24 }, { letter: "M", x: 4000, y: 1000, height: 24 },
      { letter: "D", x: 3000, y: 2000, height: 24 },
    ];
    const crops = blockCrops(labels, new Map([["H", 1], ["I", 2], ["D", 3]]), page);
    expect(crops).toEqual([
      { box: { x0: 640, y0: 640, x1: 1560, y1: 1460 }, letters: ["H", "I"], observation: null },
      { box: { x0: 2640, y0: 640, x1: 3360, y1: 1360 }, letters: ["D"], observation: 3 },
      { box: { x0: 2640, y0: 1640, x1: 3360, y1: 2360 }, letters: ["D"], observation: 3 },
    ]);
    // Two crops that overlap by less than half stay two images.
    const apart = blockCrops([{ letter: "H", x: 1000, y: 1000, height: 24 }, { letter: "H", x: 1400, y: 1000, height: 24 }],
      new Map([["H", 1]]), page);
    expect(apart).toHaveLength(2);
  });

  it("uses the sealed grid's slots, or falls back to the grid when there is no block or more blocks than slots", () => {
    const crop = { box: { x0: 0, y0: 0, x1: 10, y1: 10 }, letters: ["H"], observation: 1 };
    expect(blockTiles([crop, crop], 4)).toEqual([0, 1].map((id) => ({ id, core: crop.box, crop: crop.box, letters: ["H"], observation: 1 })));
    expect(blockTiles([], 4)).toBeNull();
    expect(blockTiles(Array(5).fill(crop), 4)).toBeNull();
  });

  it("names the blocks in the prompt and the source key", () => {
    expect(blockPromptSentence(["H"])).toBe(
      "Le bloc sanitaire repéré « TYPE: H » est au centre de l’image ; ne localise que les appareils installés de ce bloc.");
    expect(blockPromptSentence(["H", "I"])).toContain("« TYPE: H », « TYPE: I »");
    expect(blockSourceKey(["H", "I"])).toBe("bloc:H-I");
  });
});

describe("the type letter of a schematic image", () => {
  it("finds the « TYPE: » word, with its letter when the OCR read it", () => {
    expect(typeWordLetter("TYPE:")).toEqual({ letter: null });
    expect(typeWordLetter("Type")).toEqual({ letter: null });
    expect(typeWordLetter("SCHEMA TYPE :")).toEqual({ letter: null });
    expect(typeWordLetter("TYPE: e")).toEqual({ letter: "E" });
    expect(typeWordLetter("PROTOTYPE")).toBeNull();
    expect(typeWordLetter("WC")).toBeNull();
  });

  it("crops three word heights right of the word and two high around its middle, inside the render", () => {
    expect(schematicLetterCrop({ x: 100, y: 50, width: 120, height: 20 }, { width: 1000, height: 1000 }))
      .toEqual({ x: 220, y: 40, width: 60, height: 40 });
    expect(schematicLetterCrop({ x: 900, y: 0, width: 90, height: 20 }, { width: 1000, height: 30 }))
      .toEqual({ x: 990, y: 0, width: 10, height: 30 });
    expect(schematicLetterCrop({ x: 990, y: 0, width: 10, height: 20 }, { width: 1000, height: 30 })).toBeNull();
  });

  it("turns every pixel that is not white black (cyan included) and clears the ink touching the border", () => {
    const pixel = (r: number, g: number, b: number) => [r, g, b, 255];
    // 3 × 3: a cyan pixel in the middle, a grey one in a corner (not touching it), a near-white one and white elsewhere.
    const data = new Uint8ClampedArray([
      ...pixel(128, 128, 128), ...pixel(255, 255, 255), ...pixel(255, 255, 255),
      ...pixel(240, 245, 250), ...pixel(0, 255, 255), ...pixel(255, 255, 255),
      ...pixel(255, 255, 255), ...pixel(255, 255, 255), ...pixel(255, 255, 255),
    ]);
    recolourToBlack(data);
    expect([data[0], data[16], data[12]]).toEqual([0, 0, 255]);
    clearBorderInk(data, 3, 3);
    expect([data[0], data[16]]).toEqual([255, 0]);
  });

  it("reads a lone upright bar as « I » when the recognizer sees nothing, and no other shape", () => {
    const ink = (width: number, height: number, inked: (x: number, y: number) => boolean) => {
      const data = new Uint8ClampedArray(width * height * 4).fill(255);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (inked(x, y)) data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
      return data;
    };
    expect(loneBarLetter(ink(110, 75, (x, y) => x >= 15 && x <= 16 && y >= 30 && y < 48), 110, 75)).toBe("I");
    expect(loneBarLetter(ink(110, 75, (x, y) => x >= 15 && x <= 30 && y >= 30 && y < 48), 110, 75)).toBeNull();
    expect(loneBarLetter(ink(110, 75, (x, y) => (x === 15 || x === 30) && y >= 30 && y < 48), 110, 75)).toBeNull();
    expect(loneBarLetter(ink(110, 75, () => false), 110, 75)).toBeNull();
  });

  it("accepts one letter A–Z, its circle's traces aside", () => {
    expect(acceptedLetter("E")).toBe("E");
    expect(acceptedLetter("(h)")).toBe("H");
    expect(acceptedLetter("|D|")).toBe("D");
    expect(acceptedLetter("EE")).toBeNull();
    expect(acceptedLetter("8")).toBeNull();
    expect(acceptedLetter("")).toBeNull();
  });
});
