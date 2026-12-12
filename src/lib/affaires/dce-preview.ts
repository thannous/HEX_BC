export function previewKind(name: string) {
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
