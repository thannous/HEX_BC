import { crc32, exportEntryName } from "../cad/zip";
import { DCE_BYTES, DCE_FILES, dcePath, MAX_BATCH_BYTES, MAX_PARTS_PER_REQUEST, PART_BYTES, type DceFile } from "./dce";

export type Source = { path: string; size: number; stream: () => ReadableStream<Uint8Array>; crc?: number; file?: File };

export function fromFile(file: File, path = file.webkitRelativePath || file.name): Source {
  return { path, size: file.size, stream: () => file.stream(), file };
}

// Capture handles synchronously. A directory reader may return only the first 100 entries per call.
export function dropped(data: DataTransfer) {
  const handles = Array.from(data.items ?? [], (item) => item.webkitGetAsEntry?.());
  const files = Array.from(data.files);
  if (!handles.some((h) => h?.isDirectory)) return null;
  return (async () => {
    const result: Source[] = [];
    async function visit(entry: FileSystemEntry, prefix: string, depth: number) {
      if (depth > 64 || result.length >= DCE_FILES)
        throw new Error("Arborescence trop profonde ou trop de fichiers.");
      const path = prefix + entry.name;
      if (entry.isFile) {
        const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail));
        result.push(fromFile(file, path));
      } else {
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        for (;;) {
          const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail));
          if (!batch.length) break;
          for (const child of batch) await visit(child, path + "/", depth + 1);
        }
      }
    }
    for (const [i, entry] of handles.entries()) {
      if (entry) await visit(entry, "", 0);
      else if (files[i]) result.push(fromFile(files[i]));
      else throw new Error("Élément du dépôt inaccessible.");
    }
    return result;
  })();
}

function invalidZip(): never {
  throw new Error("Archive ZIP illisible, chiffrée ou non prise en charge. Sélectionnez le dossier décompressé.");
}

// Read the directory only. Both passes stream the entries, even for a single very large model.
export async function zipSources(zip: File): Promise<Source[]> {
  if (zip.size > DCE_BYTES) throw new Error("Archive de plus de 2 Gio.");
  const tail = new DataView(await zip.slice(-65557).arrayBuffer());
  let end = tail.byteLength - 22;
  while (
    end >= 0 &&
    (tail.getUint32(end, true) !== 0x06054b50 || end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)
  )
    end--;
  if (end < 0 || tail.getUint32(end + 4, true) !== 0) return invalidZip();
  const count = tail.getUint16(end + 10, true),
    length = tail.getUint32(end + 12, true),
    start = tail.getUint32(end + 16, true);
  if (
    count > 2 * DCE_FILES ||
    count !== tail.getUint16(end + 8, true) ||
    length > 16 * 1024 ** 2 ||
    start + length !== zip.size - tail.byteLength + end
  )
    return invalidZip();
  const dir = new Uint8Array(await zip.slice(start, start + length).arrayBuffer());
  const view = new DataView(dir.buffer);
  const entries: Source[] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > length || view.getUint32(at, true) !== 0x02014b50) return invalidZip();
    const flags = view.getUint16(at + 8, true),
      method = view.getUint16(at + 10, true),
      crc = view.getUint32(at + 16, true);
    const packed = view.getUint32(at + 20, true),
      size = view.getUint32(at + 24, true),
      offset = view.getUint32(at + 42, true);
    const nameEnd = at + 46 + view.getUint16(at + 28, true),
      extraEnd = nameEnd + view.getUint16(at + 30, true);
    const path = exportEntryName(dir.subarray(at + 46, nameEnd), dir.subarray(nameEnd, extraEnd), flags);
    at = extraEnd + view.getUint16(at + 32, true);
    if (!path || at > length || flags & 1 || (method !== 0 && method !== 8) || offset + 30 > start)
      return invalidZip();
    if (path.endsWith("/") && !size) continue;
    const local = new DataView(await zip.slice(offset, offset + 30).arrayBuffer());
    const pos = offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    if (local.getUint32(0, true) !== 0x04034b50 || pos + packed > start) return invalidZip();
    const blob = zip.slice(pos, pos + packed);
    entries.push({
      path: zip.name + "/" + path,
      size,
      crc,
      stream: () =>
        method === 0 ? blob.stream() : blob.stream().pipeThrough(new DecompressionStream("deflate-raw")),
    });
  }
  if (at !== length) return invalidZip();
  return entries;
}

export async function* split(source: Source) {
  let total = 0,
    filled = 0,
    crc = 0;
  let part = new Uint8Array(Math.min(source.size, PART_BYTES));
  const reader = source.stream().getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.length > source.size) invalidZip();
      if (source.crc !== undefined) crc = crc32(value, crc);
      for (let offset = 0; offset < value.length;) {
        const n = Math.min(part.length - filled, value.length - offset);
        part.set(value.subarray(offset, offset + n), filled);
        total += n;
        filled += n;
        offset += n;
        if (filled === part.length) {
          yield part;
          part = new Uint8Array(Math.min(source.size - total, PART_BYTES));
          filled = 0;
        }
      }
    }
    if (total !== source.size || (source.crc !== undefined && crc !== source.crc))
      throw new Error("Contenu incomplet ou modifié. Vérifiez le dossier.");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function partHash(part: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest("SHA-256", part);
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
}

export async function inventory(sources: Source[], report: (bytes: number) => void): Promise<DceFile[]> {
  if (!sources.length || sources.length > DCE_FILES) throw new Error("Choisissez entre 1 et 4 000 fichiers.");
  if (sources.reduce((sum, s) => sum + s.size, 0) > DCE_BYTES)
    throw new Error("Le dossier décompressé dépasse 2 Gio.");
  if (
    sources.some((s) => !dcePath.safeParse(s.path).success) ||
    new Set(sources.map((s) => s.path.normalize())).size !== sources.length
  )
    throw new Error("Chemin non pris en charge ou en double. Vérifiez les noms des fichiers.");
  const files: DceFile[] = [];
  let bytes = 0;
  for (let i = 0; i < sources.length;) {
    // Read adjacent small, raw files together. Keep each digest and progress
    // step separate and ordered. ZIP entries still need their stream and CRC.
    const group: File[] = [];
    let size = 0;
    for (let j = i; j < sources.length && group.length < MAX_PARTS_PER_REQUEST; j++) {
      const s = sources[j];
      if (!s.file || s.crc !== undefined || s.size !== s.file.size || !s.size ||
        size + s.size > MAX_BATCH_BYTES) break;
      group.push(s.file);
      size += s.size;
    }
    if (group.length > 1) {
      const outcomes = await Promise.allSettled(group.map(async (file) => {
        const data = await file.arrayBuffer();
        if (data.byteLength !== file.size) throw new Error("Contenu incomplet ou modifié. Vérifiez le dossier.");
        return partHash(new Uint8Array(data));
      }));
      for (const outcome of outcomes) {
        if (outcome.status === "rejected") throw outcome.reason;
        const hash = outcome.value;
        const { path, size } = sources[i++];
        files.push({ path, size, parts: [hash] });
        bytes += size;
        report(bytes);
      }
      continue;
    }
    const s = sources[i++];
    const parts: string[] = [];
    for await (const part of split(s)) {
      parts.push(await partHash(part));
      bytes += part.length;
      report(bytes);
    }
    files.push({ path: s.path, size: s.size, parts });
  }
  return files;
}
