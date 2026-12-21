/** Bit windows over the binary page produced by symbolBitmap. The position
 * in a window is the horizontal offset, least significant bit first. */
// The page uses packed bits. Small rotated templates and callers with
// a byte per pixel use the same matcher through packInk.
export type RasterPage = { width: number; height: number; ink: Uint8Array | DataView };

// Even starting at bit 7, a 32-bit read covers 24 consecutive pixels.
// Leave room for the unaligned last read. A row is never padded.
export const WINDOW = 24;
export function readBits(bits: DataView, start: number) {
  return bits.getUint32(start >>> 3, true) >>> (start & 7);
}
export function inkAt(ink: RasterPage["ink"], i: number) {
  return ink instanceof DataView ? readBits(ink, i) & 1 : ink[i];
}

/** Let the server's other requests run before resuming a long computation. */
export const yieldToOthers = () => new Promise<void>((resolve) => setImmediate(resolve));

export function packInk(ink: Uint8Array | DataView) {
  if (ink instanceof DataView) return ink;
  const bytes = new Uint8Array(Math.ceil(ink.length / 8) + 4);
  let i = 0;
  for (; i + 8 <= ink.length; i += 8) {
    bytes[i >>> 3] = ink[i] | ink[i + 1] << 1 | ink[i + 2] << 2 | ink[i + 3] << 3 |
      ink[i + 4] << 4 | ink[i + 5] << 5 | ink[i + 6] << 6 | ink[i + 7] << 7;
  }
  for (; i < ink.length; i++) bytes[i >>> 3] |= ink[i] << (i & 7);
  return new DataView(bytes.buffer);
}

function lowBits(count: number) {
  return (1 << Math.min(WINDOW, count)) - 1;
}

// Grow by one pixel in the four cardinal directions, keeping all four borders intact.
function spreadPage(page: RasterPage, bits: DataView) {
  const result = new DataView(bits.buffer.slice(bits.byteOffset, bits.byteOffset + bits.byteLength));
  for (let y = 1; y < page.height - 1; y++) {
    const end = (y + 1) * page.width - 1;
    for (let i = y * page.width + 1; i < end; i += WINDOW) {
      const neighbours = readBits(bits, i - 1) | readBits(bits, i + 1) |
        readBits(bits, i - page.width) | readBits(bits, i + page.width);
      const add = (neighbours & lowBits(end - i)) << (i & 7);
      const byte = i >>> 3;
      result.setUint32(byte, result.getUint32(byte, true) | add, true);
    }
  }
  return result;
}

// Count both halves of a 32-bit mask in two lookups.
const bitCount = new Uint8Array(65_536);
for (let i = 1; i < bitCount.length; i++) bitCount[i] = bitCount[i >>> 1] + (i & 1);
export function countBits(bits: number) {
  return bitCount[bits & 0xffff] + bitCount[bits >>> 16];
}

// Store cumulative sums on even rows, modulo 65536. A query covering
// at most 65535 pixels has an exact result even across a wrap. Correct
// odd boundaries with the single omitted row of the packed bitmap.
function integral({ width, height }: RasterPage, original: DataView) {
  const stride = width + 1;
  const sums = new Uint16Array(stride * ((height >>> 1) + 1));
  for (let y = 0; y + 2 <= height; y += 2) {
    const base = y * width;
    const previous = (y >>> 1) * stride + 1;
    let line = 0;
    for (let left = 0; left < width; left += WINDOW) {
      let top = readBits(original, base + left);
      let bottom = readBits(original, base + width + left);
      const end = Math.min(width, left + WINDOW);
      for (let x = left; x < end; x++) {
        line += (top & 1) + (bottom & 1);
        sums[previous + stride + x] = line + sums[previous + x];
        top >>>= 1;
        bottom >>>= 1;
      }
    }
  }
  function strip(x: number, y: number, w: number) {
    let count = 0;
    const start = (y - 1) * width + x;
    for (let i = 0; i < w; i += WINDOW) count += countBits(readBits(original, start + i) & lowBits(w - i));
    return count;
  }
  return (x: number, y: number, w: number, h: number) => {
    const end = y + h;
    const a = (y >>> 1) * stride + x, b = (end >>> 1) * stride + x;
    let total = sums[b + w] - sums[b] - sums[a + w] + sums[a];
    if (y & 1) total -= strip(x, y, w);
    if (end & 1) total += strip(x, end, w);
    return total & 0xffff;
  };
}

export function indexRasterPage(page: RasterPage) {
  const original = packInk(page.ink);
  const tolerant = spreadPage(page, original);
  // On sparse plans, counting just the candidate windows is cheaper than
  // building a second, page-sized index. Amortise that index on dense plans.
  let windowsLeft = Math.floor(page.width * page.height / 6);
  let indexed: ReturnType<typeof integral> | undefined;
  function countInk(x: number, y: number, width: number, height: number) {
    if (width * height <= 0xffff) {
      if (indexed) return indexed(x, y, width, height);
      windowsLeft -= Math.ceil(width / WINDOW) * height;
      if (windowsLeft < 0) {
        indexed = integral(page, original);
        return indexed(x, y, width, height);
      }
    }
    let count = 0;
    for (let row = y; row < y + height; row++) {
      const start = row * page.width + x;
      for (let i = 0; i < width; i += WINDOW) {
        count += countBits(readBits(original, start + i) & lowBits(width - i));
      }
    }
    return count;
  }
  return { original, tolerant, countInk };
}

/** For each even starting position in this window, at least eight of the
 * ten probes must hit. The three masks accept zero, one or two misses. */
export function probeCandidates(tolerant: DataView, base: number, probes: number[]) {
  // Miss all three spaced probes and the window cannot reach eight.
  const a = readBits(tolerant, base + probes[0]);
  const b = readBits(tolerant, base + probes[4]);
  const c = readBits(tolerant, base + probes[8]);
  let twoMisses = (a | b | c) & 0x555555;
  if (!twoMisses) return 0;
  let oneMiss = ((a & b) | ((a | b) & c)) & twoMisses;
  let all = a & b & c & twoMisses;
  for (let i = 1; i < probes.length && twoMisses; i++) {
    if (i === 4 || i === 8) continue;
    const matches = readBits(tolerant, base + probes[i]);
    twoMisses = (twoMisses & matches) | oneMiss;
    oneMiss = (oneMiss & matches) | all;
    all &= matches;
  }
  return twoMisses;
}

export function patternWindows(indices: number[]) {
  const windows: { start: number; mask: number; remaining: number }[] = [];
  for (let i = 0; i < indices.length;) {
    const start = indices[i++];
    let mask = 1;
    // In a pattern as wide as the sheet the padded offsets can repeat.
    // Count each of them just as the pixel loop does.
    while (i < indices.length && indices[i] > indices[i - 1] && indices[i] - start < WINDOW) {
      mask |= 1 << (indices[i++] - start);
    }
    windows.push({ start, mask, remaining: indices.length - i });
  }
  return windows;
}
