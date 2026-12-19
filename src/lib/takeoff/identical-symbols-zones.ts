import { indexSymbolPage, SymbolIndexLimit } from "./bench/count-pins/symbols";
import { vectorSymbolHitsInZones, type SymbolPattern } from "./count-marks-symbol-vector";
import type { IdenticalSymbolsRequest } from "./identical-symbols-contracts";
import {
  identicalSymbolsAtPoint, identicalSymbolsInBox, outlineReading, SYMBOL_MAX_EDGE_PT, symbolNeighbourhood, tapRadius,
  type FrameHint, type IdenticalSymbolsReading, type VectorReading,
} from "./identical-symbols-match";
import { zoneInstallationOf } from "./identical-symbols-zones-legend";
import { vectorPathOfRun, type CompactVectorPage, type VectorPageExtraction } from "./vectors/extraction";
import type { Box } from "./vectors/geometry";

// A path belongs to the cell of its first vertex, in sheet points. No geometry is clipped at cell edges.
const CELL = 24;
const MAX_AXIS = 512;
const BATCH = 48_000;
const MAX_PATHS = 120_000;
const MAX_POINTS = 1_800_000;
const yieldThread = () => new Promise<void>((resolve) => setImmediate(resolve));
const limited = (): IdenticalSymbolsReading => ({ status: "limited", example: null, occurrences: [] });

function localIndex(page: VectorPageExtraction, stop: () => boolean) {
  try {
    return indexSymbolPage(page, { stop, maxFillChecks: 4_194_304 });
  } catch (error) {
    if (error instanceof SymbolIndexLimit) return null;
    throw error;
  }
}

/** Keep the PDF worker's packed points and runs. An additional three integers per path
 * let the matcher visit just the cells around the example and around possible copies. */
export async function symbolZones(source: CompactVectorPage) {
  const { width, height, points, pathRuns: runs, pathCount } = source;
  const step = Math.max(CELL, width / MAX_AXIS, height / MAX_AXIS);
  const cols = Math.ceil(width / step), rows = Math.ceil(height / step);
  const col = (x: number) => Math.max(0, Math.min(cols - 1, Math.floor(x / step)));
  const row = (y: number) => Math.max(0, Math.min(rows - 1, Math.floor(y / step)));
  const cell = (start: number) => row(points[2 * start + 1]) * cols + col(points[2 * start]);
  const head = new Int32Array(cols * rows).fill(-1);
  const counts = new Uint32Array(head.length);
  const pointCounts = new Uint32Array(head.length);
  const next = new Int32Array(pathCount);
  const starts = new Uint32Array(pathCount);
  const run = new Uint32Array(pathCount);
  let id = 0, start = 0;
  for (let i = 0; i < runs.length; i += 4) {
    for (let n = runs[i + 1]; n > 0; n--) {
      const c = cell(start);
      next[id] = head[c];
      head[c] = id;
      counts[c]++;
      pointCounts[c] += runs[i + 2];
      starts[id] = start;
      run[id++] = i;
      start += runs[i + 2];
      if (id % 131072 === 0) await yieldThread();
    }
  }
  const legend = await zoneInstallationOf(source);
  // Reserve room for one complete answer (at most 200 occurrences), scoped to this page.
  let last: { key: string; answer: IdenticalSymbolsReading } | undefined;
  const weight = [points, runs, head, counts, pointCounts, next, starts, run].reduce((sum, a) => sum + a.byteLength, 0)
    + source.groups.length * 160 + source.texts.length * 256 + 256 * 1024;

  function cells(box: Box) {
    const ids: number[] = [];
    const right = col(box.x1), bottom = row(box.y1);
    for (let y = row(box.y0); y <= bottom; y++) {
      for (let x = col(box.x0); x <= right; x++) if (counts[y * cols + x]) ids.push(y * cols + x);
    }
    return ids;
  }

  // Materialise only the current batch, preserving paint order, fill associations and global coordinates.
  function read(selected: Iterable<number>, stop: () => boolean, owned?: Set<number>, retry?: Set<number>) {
    const ids: number[] = [];
    let vertices = 0;
    for (const c of selected) {
      for (let p = head[c]; p >= 0; p = next[p]) {
        vertices += runs[run[p] + 2];
        if (ids.length >= MAX_PATHS || vertices > MAX_POINTS) return null;
        ids.push(p);
      }
    }
    ids.sort((a, b) => a - b);
    const anchors: number[] = [];
    const paths = ids.map((p, index) => {
      const i = run[p];
      if (owned?.has(cell(starts[p])) && (!retry || retry.has(starts[p]))) anchors.push(index);
      return vectorPathOfRun(runs[i], starts[p], runs[i + 2], runs[i + 3]);
    });
    const page: VectorPageExtraction = { ...source, paths };
    const index = stop() ? null : localIndex(page, stop);
    return index && { page, anchors, index };
  }

  /** For every possible anchor, cover the whole symbol under any rotation or reflection.
   * The distance between two vertices of the transformed anchor cannot exceed its box diagonal.
   * Divide by their known distance in the model to bound the scale (also capped at 4 by the matcher). */
  async function* batches(pattern: SymbolPattern, stop: () => boolean, retry?: Set<number>) {
    const first = pattern.shapes[0];
    const xy = pattern.shapes.flatMap((s) => s.xy);
    const x = xy.filter((_, i) => i % 2 === 0), y = xy.filter((_, i) => i % 2);
    const diameter = Math.hypot(Math.max(...x) - Math.min(...x), Math.max(...y) - Math.min(...y));
    const baseline = Math.sqrt(pattern.norm);
    const radii = new Float32Array(head.length);
    let path = 0;
    for (let i = 0; i < runs.length; i += 4) {
      const end = path + runs[i + 1], n = runs[i + 2];
      const closed = runs[i + 3] === 1 || runs[i + 3] === 2;
      if (closed === first.closed && (n === first.n || (closed && n === first.n + 1))) {
        for (; path < end; path++) {
          if (path > 0 && path % 65536 === 0) {
            await yieldThread();
            if (stop()) return;
          }
          if (retry && !retry.has(starts[path])) continue;
          const s = 2 * starts[path];
          let left = points[s], top = points[s + 1], right = left, bottom = top;
          for (let j = s + 2; j < s + 2 * n; j += 2) {
            left = Math.min(left, points[j]); right = Math.max(right, points[j]);
            top = Math.min(top, points[j + 1]); bottom = Math.max(bottom, points[j + 1]);
          }
          const scale = Math.hypot(right - left, bottom - top) / baseline;
          if (scale < 0.25 - 1e-6) continue;
          const c = cell(starts[path]);
          radii[c] = Math.max(radii[c], Math.min(4.000001, scale) * diameter + 1);
        }
      }
      path = end;
      if (i % 131072 === 0) {
        if (stop()) return;
        await yieldThread();
      }
    }
    const selected = new Set<number>(), owned = new Set<number>();
    let paths = 0, vertices = 0;
    for (let c = 0; c < radii.length; c++) {
      if (!radii[c]) continue;
      if (stop()) return;
      const left = c % cols * step, top = Math.floor(c / cols) * step, pad = radii[c];
      const region = cells({ x0: left - pad, x1: left + step + pad, y0: top - pad, y1: top + step + pad });
      let more = 0, pointsAdded = 0;
      for (const k of region) if (!selected.has(k)) { more += counts[k]; pointsAdded += pointCounts[k]; }
      if (paths && (paths + more > BATCH || vertices + pointsAdded > MAX_POINTS)) {
        yield read(selected, stop, owned, retry);
        await yieldThread();
        if (stop()) return;
        selected.clear(); owned.clear(); paths = 0; vertices = 0;
      }
      owned.add(c);
      for (const k of region) if (!selected.has(k)) {
        selected.add(k);
        paths += counts[k];
        vertices += pointCounts[k];
      }
    }
    if (paths && !stop()) yield read(selected, stop, owned, retry);
  }

  const outlines: NonNullable<VectorReading["outlines"]> = {
    length: pathCount,
    groupAt: (id) => runs[run[id]],
    path: (id) => vectorPathOfRun(runs[run[id]], starts[id], runs[run[id] + 2], runs[run[id] + 3]),
    *nearby(box) {
      for (const c of cells(box)) for (let p = head[c]; p >= 0; p = next[p]) {
        const x = points[2 * starts[p]], y = points[2 * starts[p] + 1];
        if (x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1) yield p;
      }
    },
  };

  async function find(request: IdenticalSymbolsRequest, deadline: number, aborted: () => boolean, suggestFrame?: FrameHint) {
    const stop = () => aborted() || performance.now() >= deadline;
    if (stop()) return limited();
    const { at, box } = request;
    const key = at ? [at.x, at.y, at.tolerance].join(",") : [box!.x0, box!.y0, box!.x1, box!.y1].join(",");
    if (last?.key === key) return structuredClone(last.answer);
    // Keep an extra full neighbour beyond the tap's possible group: a stroke joining a
    // wall across the margin must still be able to disqualify an oversized symbol.
    const pad = at ? tapRadius(at.tolerance, width) + 2 * SYMBOL_MAX_EDGE_PT + 1 : 1;
    const window = cells({ x0: (at?.x ?? box!.x0) * width - pad, y0: (at?.y ?? box!.y0) * height - pad,
      x1: (at?.x ?? box!.x1) * width + pad, y1: (at?.y ?? box!.y1) * height + pad });
    const seed = read(window, stop);
    if (!seed) {
      if (!at || stop()) return limited();
      const point = { x: at.x * width, y: at.y * height, radiusOnPage: at.tolerance * width };
      const recovered = await outlineReading(source, outlines, point, stop, legend.onInstallation);
      return recovered ? { ...recovered, status: "limited" as const } : limited();
    }
    const { page, index } = seed;
    const reading: VectorReading = {
      page, index, get area() { return symbolNeighbourhood(page); }, onInstallation: legend.onInstallation,
      outlines,
      matchZones: (pattern) => vectorSymbolHitsInZones(page, pattern, index.paintedWith(pattern.ids), deadline,
        (retry) => batches(pattern, stop, retry), aborted),
    };
    if (stop()) return limited();
    const answer = await (at ? identicalSymbolsAtPoint(reading, at, deadline, { aborted }, suggestFrame)
      : identicalSymbolsInBox(reading, box!, deadline, { aborted }));
    if (answer?.status === "vector" && legend.limited) return { ...answer, status: "limited" as const };
    if (answer?.status === "vector" && !stop()) last = { key, answer: structuredClone(answer) };
    return answer;
  }
  return { weight, find, ...legend };
}
