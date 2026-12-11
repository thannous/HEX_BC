// A zip archive read by its directory, which sits at the end of the file: the
// names, the sizes and the place of each entry. An entry is unfolded only when
// asked for, and never past the size it is asked under: the archive comes from
// outside and may announce anything. What is unfolded is checked against the
// checksum the directory keeps of it: bytes that changed on their way are not read.

export type ZipArchive = {
  names: string[];
  /** The size the directory announces for that entry once unfolded; null when it is absent. */
  size(name: string): number | null;
  /** The entry of that name; null when it is absent, larger than `maxBytes`, encrypted, damaged, not what its checksum says, or packed in a way that is not read. */
  read(name: string, maxBytes: number): Promise<Uint8Array | null>;
};

type ZipEntry = { name: string; method: number; crc: number; packedSize: number; size: number; offset: number; encrypted: boolean };

const LOCAL_ENTRY = 0x04034b50, DIRECTORY_ENTRY = 0x02014b50, DIRECTORY_END = 0x06054b50;
const END_SIZE = 22, MAX_COMMENT = 0xffff;
const STORED = 0, DEFLATED = 8;
/** Past this a field holds a placeholder: the true value is in a zip64 record, which is not read. */
const ZIP64 = 0xffffffff;

let crcTable: Uint32Array | null = null;

/** The CRC-32 a zip keeps of each entry. */
export function crc32(bytes: Uint8Array, previous = 0): number {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
  });
  let crc = previous ^ 0xffffffff;
  for (let at = 0; at < bytes.length; at += 1) crc = crcTable[(crc ^ bytes[at]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ZIP's original character set (bytes 0x80–0xff). TextDecoder has no CP437 decoder.
const CP437 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" +
  "└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";
const utf8Path = new TextDecoder("utf-8", { fatal: true });

export function exportEntryName(raw: Uint8Array, extra: Uint8Array, flags: number): string | null {
  try {
    if (flags & 0x0800) return utf8Path.decode(raw);
    const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
    for (let at = 0; at + 4 <= extra.length;) {
      const tag = view.getUint16(at, true), length = view.getUint16(at + 2, true);
      const data = at + 4;
      if (data + length > extra.length) return null;
      // Info-ZIP Unicode Path is bound to the legacy name by its CRC.
      if (tag === 0x7075 && length >= 5 && extra[data] === 1 && view.getUint32(data + 1, true) === crc32(raw)) {
        return utf8Path.decode(extra.subarray(data + 5, data + length));
      }
      at = data + length;
    }
    return Array.from(raw, byte => byte < 128 ? String.fromCharCode(byte) : CP437[byte - 128]).join("");
  } catch { return null; }
}

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** Unfolds deflated data into exactly `size` bytes; null when it is damaged or unfolds into more or less. */
async function inflate(packed: Uint8Array, size: number): Promise<Uint8Array | null> {
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(packed.slice());
      controller.close();
    },
  });
  const reader = source.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const out = new Uint8Array(size);
  let filled = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (filled + value.length > size) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      out.set(value, filled);
      filled += value.length;
    }
  } catch {
    return null;
  }
  return filled === size ? out : null;
}

/** Null when the bytes are not a zip whose directory can be read whole. */
export function openZip(bytes: Uint8Array, options?: { maxEntries: number; uniqueNames: boolean }): ZipArchive | null {
  if (!isZip(bytes) || bytes.length < END_SIZE) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record closes the file, or stands before a comment.
  let end = -1;
  for (let at = bytes.length - END_SIZE, floor = Math.max(0, at - MAX_COMMENT); at >= floor; at -= 1) {
    if (view.getUint32(at, true) === DIRECTORY_END) {
      end = at;
      break;
    }
  }
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true), directorySize = view.getUint32(end + 12, true), directory = view.getUint32(end + 16, true);
  if (count === 0xffff || directory === ZIP64 || directory + directorySize > end) return null;
  if (options && (count > options.maxEntries || view.getUint16(end + 4, true) !== 0
    || view.getUint16(end + 6, true) !== 0 || view.getUint16(end + 8, true) !== count)) return null;

  const decoder = new TextDecoder("utf-8");
  const entries = new Map<string, ZipEntry>();
  for (let at = directory, index = 0; index < count; index += 1) {
    if (at + 46 > end || view.getUint32(at, true) !== DIRECTORY_ENTRY) return null;
    const nameLength = view.getUint16(at + 28, true), next = at + 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (next > end) return null;
    const nameEnd = at + 46 + nameLength;
    const raw = bytes.subarray(at + 46, nameEnd);
    const name = options ? exportEntryName(raw, bytes.subarray(nameEnd, nameEnd + view.getUint16(at + 30, true)), view.getUint16(at + 8, true)) : decoder.decode(raw);
    if (name === null || (options?.uniqueNames && entries.has(name))) return null;
    // A name met twice keeps its first entry: what the directory lists first is what is read.
    if (!entries.has(name)) {
      entries.set(name, {
        name,
        encrypted: (view.getUint16(at + 8, true) & 1) === 1,
        method: view.getUint16(at + 10, true),
        crc: view.getUint32(at + 16, true),
        packedSize: view.getUint32(at + 20, true),
        size: view.getUint32(at + 24, true),
        offset: view.getUint32(at + 42, true),
      });
    }
    at = next;
  }

  return {
    names: [...entries.keys()],
    size: (name) => entries.get(name)?.size ?? null,
    async read(name, maxBytes) {
      const entry = entries.get(name);
      if (!entry || entry.encrypted || entry.size > maxBytes || entry.size === ZIP64 || entry.packedSize === ZIP64 || entry.offset === ZIP64) return null;
      if (entry.offset + 30 > bytes.length || view.getUint32(entry.offset, true) !== LOCAL_ENTRY) return null;
      const data = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
      if (data + entry.packedSize > bytes.length) return null;
      const packed = bytes.subarray(data, data + entry.packedSize);
      const unfolded = entry.method === STORED ? (entry.packedSize === entry.size ? packed.slice() : null) : entry.method === DEFLATED ? await inflate(packed, entry.size) : null;
      return unfolded && crc32(unfolded) === entry.crc ? unfolded : null;
    },
  };
}
