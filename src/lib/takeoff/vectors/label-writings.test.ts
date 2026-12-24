import { describe, expect, it } from "vitest";

import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { isPipeSizeAlone, usualWriting } from "@/lib/takeoff/vectors/label-writings";
import { readLabelBlocks } from "@/lib/takeoff/vectors/labels";
import { parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";

// The other ways a design office writes a pipe's label (label-writings.ts), written before the change. Ways to go wrong:
// - « EUØ100 », « Ø100 EU », « Ø200mm », « PVC 100 », « EF 14/16 », « EP05 Ø100 » leave the pipe without its network or its size;
// - a thickness (« Ø100 EP 10 cm », « EP 20 »), a slope, a scale, a room's area or a section becomes a network or a size;
// - what parsePipeLabel already reads is read otherwise;
// - « 450Ø », « Ø = 600 mm », « 100 mm Ø @ 1:80 » or « dia. 150 » leave the pipe without its size, or a scale, a
//   door, a number of holes (« 3 Ø 100 »), or a section becomes one.

const read = (text: string) => {
  const { network, dn } = parsePipeLabel(usualWriting(text), { air: true });
  return [network, dn];
};

describe("usualWriting", () => {
  it.each([
    ["EUØ100", "EU", 100], ["EUDN100", "EU", 100], ["Ø100 EU", "EU", 100], ["DN100EU", "EU", 100], ["Ø250 PVC EP 3 %", "EP", 250],
    ["2.0 % DN 100", null, 100], ["2 % Ø100 EV", "EV", 100], ["Ø200mm", null, 200], ["EU Ø200mm", "EU", 200], ["EU diam 100", "EU", 100],
    ["EP05 Ø100", "EP", 100], ["EP18+19 - Ø140", "EP", 140], ["PVC 100", null, 100], ["EU 100", "EU", 100], ["EU PVC 125 2 %", "EU", 125], ["EU 40 2 %", "EU", 40], ["EU PVC 40", "EU", 40],
    ["EF 14/16", "EF", 14], ["ECS 12x16", "ECS", 12], ["EF Ø16x2", "EF", 16], ["EF 20x2,0", "EF", 20], ["EUf Ø125", "EU", 125],
  ])("reads « %s »", (text, network, dn) => expect(read(text)).toEqual([network, dn]));

  it.each([
    ["450Ø", null, 450], ["225Ø @ 1:80", null, 225], ["EU 225Ø @ 1:80", "EU", 225], ["100 mm Ø", null, 100], ["100mmØ EP", "EP", 100], ["Ø= 600 mm", null, 600],
    ["EP Ø : 300", "EP", 300], ["dia. 150mm", null, 150], ["150 dia PVC", null, 150], ["EU 150 @ 1:100", "EU", 150],
  ])("reads « %s », its number before or away from its sign", (text, network, dn) => expect(read(text)).toEqual([network, dn]));

  it.each(["3 Ø 100", "PP 60 x 60", "PVC 100 x 50", "600x400 PVC", "PVC 60x60x2", "25x2,3", "ech. 1:100", "plan @ 1:50", "PP 200 x 210", "indiana 12"])("finds no size in « %s » it did not", (text) => {
    expect(usualWriting(text)).toBe(text);
  });

  it.each(["EU PVC Ø100", "EF - PVC PRESSION DN 40", "CHW-S DN 65", "EU/EV Ø160 SN8", "Alimentation EF DN 20 vers cuisine", "Ø125", "REGARD EP 600x600",
    "Ø100 EP 10 cm", "EP 20", "EP 100", "Ø100 ep 5", "ech 1/50", "EF 1/50", "PVC 2024", "PVC 12,5 m²", "EU vers R12", "EU 2 %", "EU 100 x 50", "EU 100 m", "EU 40", "EV 50"])("leaves « %s » as printed", (text) => {
    expect(usualWriting(text)).toBe(text);
  });
});

describe("isPipeSizeAlone", () => {
  it.each(["Ø200", "DN 25", "PVC Ø100", "Ø200 PVC SN8 3 % ->", "DN 40 calorifugé", "Ø125 L = 12,40 m", "Multi-C - DN40", "Réseau R2 DN 25", "DN 25 vers CTA", "Ø14/16", "PVC 100", "225Ø @ 1:80", "Ø= 600 mm", "Dia. 150mm uPVC @ 1:100",
    "i=0,006 m/m d=67,00 m Ø= 800 mm", "Ø300 PVC p = 0,01 m/m L = 32,50 m"])("« %s » is a pipe's size", (text) => {
    expect(isPipeSizeAlone(text)).toBe(true);
  });
  it.each(["EU Ø100", "Réservation Ø200", "Carottage Ø 150", "Regard Ø800", "Ø100 à conserver", "Vanne DN 50", "PVC", "2 %", "400x200", "120", "Poteau Ø 40", "Ø200 VMC", "Regard 800Ø", "Percement 100 mm Ø", "PP 60 x 60"])("« %s » is not", (text) => {
    expect(isPipeSizeAlone(text)).toBe(false);
  });
});

describe("readLabelBlocks with the other writings", () => {
  const line = (str: string, y: number, color?: string): VectorText => ({ str, x: 100, y, width: 3.3 * str.length, height: 6, angle: 0, ...(color && { color }) });
  const dns = (texts: readonly VectorText[], writings: boolean) => readLabelBlocks(texts, { writings }).map(({ label: { network, dn } }) => [network, dn]);
  it("reads a size under a size as another pipe's, and a size under its network as before", () => {
    expect(dns([line("DN 20", 100), line("DN 32", 108)], true)).toEqual([[null, 20], [null, 32]]);
    expect(dns([line("EU PVC", 100), line("Ø100", 108)], true)).toEqual([["EU", 100]]);
  });
  it("stacks no two lines written in two pens of the drawing, black and grey ones as before", () => {
    const texts = (below?: string) => readLabelBlocks([line("EF", 100, "#0070c0"), line("++", 108, below)], { writings: true }).map(({ text }) => text);
    expect(texts("#d01020")).toEqual(["EF"]);
    for (const same of ["#0070c0", "#000000", undefined]) expect(texts(same)).toEqual(["EF ++"]);
  });
  it("keeps a size printed over the name its line repeats, not two sizes printed over each other", () => {
    const over = (...texts: VectorText[]) => readLabelBlocks(texts, { writings: true }).map(({ superposed }) => superposed);
    const small: VectorText = { ...line("EF", 101), height: 3 };
    expect(over(line("DN 20", 100), small)).toEqual([false, false]);
    expect(over(line("DN 20", 100), { ...line("DN 32", 102), height: 3 })).toEqual([true, true]);
    expect(readLabelBlocks([line("DN 20", 100), small]).map(({ superposed }) => superposed)).toEqual([true, true]);
  });
  it("is asked for: the other readers read a label as before", () => {
    expect(dns([line("EUØ100", 100)], true)).toEqual([["EU", 100]]);
    expect(dns([line("EUØ100", 100)], false)).not.toEqual([["EU", 100]]);
  });
});
