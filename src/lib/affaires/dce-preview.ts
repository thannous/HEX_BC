export const DCE_IFC_MAX_BYTES = 384 * 1024 ** 2;
// Only the transient conversion. DWG originals are still limited to 50 MiB.
export const DCE_DXF_MAX_BYTES = 192 * 1024 ** 2;

export function previewKind(name: string) {
  if (/\.dwg$/i.test(name)) return "dwg";
  if (/\.ifc$/i.test(name)) return "ifc";
  if (/\.pdf$/i.test(name)) return "pdf";
  if (/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(name)) return "image";
  if (/\.docx?$/i.test(name)) return "word";
  if (/\.xls[xm]?$/i.test(name)) return "excel";
  return null;
}

export type SheetPreview = {
  kind: "excel";
  sheets: string[];
  columns: string[];
  rows: { number: number; cells: Record<string, string> }[];
  truncated: boolean;
};

export type OfficePreview = SheetPreview | { kind: "word"; text: string; truncated: boolean };
