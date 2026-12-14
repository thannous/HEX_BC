/** Bit windows over the binary page produced by symbolBitmap. The position
 * in a window is the horizontal offset, least significant bit first. */
type Bitmap = { width: number; height: number; ink: Uint8Array };

// Even starting at bit 7, a 32-bit read covers 24 consecutive pixels.
// Leave room for the unaligned last read. A row is never padded.
export const WINDOW = 24;
export function readBits(bits: DataView, start: number) {
  return bits.getUint32(start >>> 3, true) >>> (start & 7);
}

function pack(ink: Uint8Array) {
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
function spreadPage(page: Bitmap, bits: DataView) {
  const result = new DataView(bits.buffer.slice(0));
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

export function countBits(bits: number) {
  // Sum the bits within pairs, nibbles, then bytes and add the four bytes.
  bits -= (bits >>> 1) & 0x55555555;
  bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
  return Math.imul((bits + (bits >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

function integral(page: Bitmap) {
  const stride = page.width + 1;
  const sums = new Uint16Array(stride * (page.height + 1));
  for (let y = 0; y < page.height; y++) {
    let line = 0;
    for (let x = 0; x < page.width; x++) {
      line += page.ink[y * page.width + x];
      const i = (y + 1) * stride + x + 1;
      sums[i] = line + sums[i - stride];
    }
  }
  return (x: number, y: number, width: number, height: number) => {
    const a = y * stride + x, b = a + height * stride;
    // The four prefixes may wrap. The difference modulo 2^16 is exact for
    // every queried pattern (at most 96 × 96 binary pixels).
    return (sums[b + width] - sums[b] - sums[a + width] + sums[a]) & 0xffff;
  };
}

export function indexRasterPage(page: Bitmap) {
  const original = pack(page.ink);
  const tolerant = spreadPage(page, original);
  // On sparse plans, counting just the candidate windows is cheaper than
  // building a second, page-sized index. Amortise that index on dense plans.
  let windowsLeft = Math.floor(page.ink.length / 6);
  let indexed: ReturnType<typeof integral> | undefined;
  function countInk(x: number, y: number, width: number, height: number) {
    if (width * height <= 0xffff) {
      if (indexed) return indexed(x, y, width, height);
      windowsLeft -= Math.ceil(width / WINDOW) * height;
      if (windowsLeft < 0) {
        indexed = integral(page);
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
  let all = 0x555555, oneMiss = all, twoMisses = all;
  for (let i = 0; i < probes.length && twoMisses; i++) {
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
