import { z } from "zod";
import { AFFAIRE_INTAKE_ALLOWED_EXTENSIONS, AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES } from "./intake";

export const DCE_BYTES = 2 * 1024 ** 3;
export const DCE_FILES = 4000;
// Even 500 paths of 1,024 escaped UTF-16 units and all the part hashes fit under 4 MiB.
export const MANIFEST_PAGE = 500;
export const PART_BYTES = 3 * 1024 ** 2;
// Keep grouped uploads small, including when a browser copies the multipart body.
export const MAX_BATCH_BYTES = 512 * 1024;
export const MAX_PARTS_PER_REQUEST = 16;
export const DCE_PARTS_HEADER = "X-MergeOne-DCE-Parts";
export const dceHash = z.string().regex(/^[a-f0-9]{64}$/);
function consistent(files: { size: number; parts: string[] }[]) {
  const sizes = new Map<string, number>();
  return files.every((f) =>
    f.parts.every((hash, i) => {
      const bytes = Math.min(f.size - i * PART_BYTES, PART_BYTES);
      if (sizes.has(hash)) return sizes.get(hash) === bytes;
      sizes.set(hash, bytes);
      return true;
    }),
  );
}
export const dcePath = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (path) =>
      !/[\\:]/.test(path) &&
      !Array.from(path).some((c) => c.charCodeAt(0) < 32) &&
      path.split("/").every((p) => p.trim() && p !== "." && p !== ".." && p.length <= 255),
  );
export const dceManifest = z
  .array(
    z
      .object({
        path: dcePath,
        size: z.number().int().min(0).max(DCE_BYTES),
        parts: z.array(dceHash).max(Math.ceil(DCE_BYTES / PART_BYTES)),
      })
      .strict(),
  )
  .min(1)
  .max(DCE_FILES)
  .refine(
    (files) =>
      files.every((file) => file.parts.length === Math.ceil(file.size / PART_BYTES)) &&
      consistent(files) &&
      new Set(files.map((file) => file.path.normalize())).size === files.length &&
      files.reduce((total, file) => total + file.size, 0) <= DCE_BYTES,
    "Chemins en double, inventaire incomplet ou dossier supérieur à 2 Gio.",
  );
export type DceFile = z.infer<typeof dceManifest>[number];

export function usable(file: DceFile) {
  const ext = file.path
    .split("/")
    .at(-1)
    ?.match(/^.+\.([^.]+)$/)?.[1]
    .toLowerCase();
  return (
    file.size > 0 &&
    file.size <= AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES &&
    AFFAIRE_INTAKE_ALLOWED_EXTENSIONS.some((x) => x === ext)
  );
}
