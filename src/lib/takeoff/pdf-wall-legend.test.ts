import { expect, it } from "vitest";
import { matchHatch, sampleHatch, wallStrip } from "./pdf-wall-legend";
it("uses the marked legend on a scanned wall and queues ambiguous samples", () => {
  const width = 100,
    data = new Uint8ClampedArray(width * 40 * 4).fill(255);
  for (let y = 0; y < 40; y++)
    for (let x = 0; x < width; x++)
      if ((x + y) % 8 < 3) data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
  const image = { width, height: 40, data },
    swatch = sampleHatch(image, wallStrip([6, 20], [35, 20], [20, 10]));
  const wall = sampleHatch(image, wallStrip([45, 20], [90, 20], [55, 10]));
  const legend = [{ kind: "cloison" as const, sample: swatch }];
  expect(matchHatch(wall, legend)).toBe("cloison");
  expect(matchHatch(wall, [...legend, { kind: "comptoir", sample: swatch }])).toBe("à revoir");
});
