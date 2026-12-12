// A display-only mesh. Snap neighbouring vertices to an existing vertex of this
// shape, keeping separate axes so thin ducts and flat plates retain their outline.
// Never substitute this geometry for that used by the quantity reader.
export function clusterSurface(vertices: Float32Array, indices: Uint32Array, divisions: number) {
  const count = Math.floor(vertices.length / 6);
  const low = [Infinity, Infinity, Infinity],
    high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; ++i) {
    for (let j = 0; j < 3; ++j) {
      const value = vertices[6 * i + j];
      if (!Number.isFinite(value)) return null;
      low[j] = Math.min(low[j], value);
      high[j] = Math.max(high[j], value);
    }
  }
  const scale = low.map((v, j) => (high[j] === v ? 0 : divisions / (high[j] - v)));
  const width = divisions + 1;
  const cells = new Uint32Array(width ** 3);
  const remap = new Uint32Array(count);
  const points = new Float32Array(6 * Math.min(count, cells.length));
  let used = 0;
  for (let i = 0; i < count; ++i) {
    let cell = 0;
    for (let j = 0; j < 3; ++j) cell = cell * width + Math.round((vertices[i * 6 + j] - low[j]) * scale[j]);
    if (!cells[cell]) {
      points.set(vertices.subarray(i * 6, i * 6 + 6), used * 6);
      cells[cell] = ++used;
    }
    remap[i] = cells[cell] - 1;
  }
  if (used === count) return null;
  let kept = 0;
  const seen = new Set<number>();
  const faces = new Uint32Array(indices.length);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    if (indices[i] >= count || indices[i + 1] >= count || indices[i + 2] >= count) continue;
    const a = remap[indices[i]],
      b = remap[indices[i + 1]],
      c = remap[indices[i + 2]];
    if (a === b || b === c || a === c) continue;
    // Both sides are visible in the viewer. Keep just one face per triplet.
    const lo = Math.min(a, b, c),
      hi = Math.max(a, b, c);
    const key = (lo * used + (a + b + c - lo - hi)) * used + hi;
    if (seen.has(key)) continue;
    seen.add(key);
    faces[kept++] = a;
    faces[kept++] = b;
    faces[kept++] = c;
  }
  return kept
    ? {
        vertices: points.subarray(0, used * 6),
        indices: faces.subarray(0, kept),
      }
    : null;
}
