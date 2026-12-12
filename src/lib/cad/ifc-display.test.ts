import { expect, it } from "vitest";
import { clusterSurface } from "./ifc-display";

it("simplifies only the visual copy, preserving thin axes and dropping duplicate or degenerate faces", () => {
  const vertices = new Float32Array([
    0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 0, 1, 0, 0.001, 0, 0, 0, 1, 0.001, 0, 0, 0, 0, 1,
  ]);
  const indices = new Uint32Array([0, 1, 2, 3, 2, 1, 0, 1, 3, 5, 0, 1]);
  const result = clusterSurface(vertices, indices, 3);
  expect(result?.indices).toEqual(new Uint32Array([0, 1, 2]));
  expect(result?.vertices).toEqual(vertices.slice(0, 18));
  expect(indices).toHaveLength(12);
  expect(clusterSurface(vertices, new Uint32Array([0, 1, 3]), 3)).toBeNull();
});
