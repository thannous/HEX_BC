import { expect, it } from "vitest";
import { extrudeMeasurements, projectScene } from "./measurement-scene";
it("keeps the slab opening and extends the soffit downward in site metres", () => {
  const faces = extrudeMeasurements([
    {
      id: "a",
      label: "Trémie",
      kind: "retombée",
      base: 3,
      height: 0.4,
      width: 0.1,
      shape: {
        lines: [],
        polygons: [
          [
            [
              [0, 0],
              [4, 0],
              [4, 4],
              [0, 4],
            ],
            [
              [1, 1],
              [2, 1],
              [2, 2],
              [1, 2],
            ],
          ],
        ],
      },
    },
  ]);
  expect(faces).toHaveLength(10);
  expect(faces[0].rings.map((r) => r[0][2])).toEqual([2.6, 2.6]);
  expect(faces.find((f) => f.top)?.rings).toHaveLength(2);
  expect(projectScene(faces, 45, 35).viewBox.split(" ").map(Number).every(Number.isFinite)).toBe(true);
});
