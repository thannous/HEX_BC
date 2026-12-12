import { loadLabPdf } from "@/components/takeoff/lab/lab-pdf";
import type { Extract } from "@/lib/estimates/review/documents";

// The original stays in this tab. The review never sends these pages to a server, a tool or the assistant.
export async function extractOffer(file: File, signal: AbortSignal): Promise<Extract> {
  const name = file.name;
  if (file.size > 20 * 1024 * 1024) throw new Error("Fichier de plus de 20 Mio.");
  const pages: string[] = [];
  const rows: NonNullable<Extract["rows"]> = [];
  let remaining = 600000, limited = false;
  function keep(text: string) {
    if (!text.trim() || text.length > remaining) limited = true;
    pages.push(text.slice(0, remaining));
    remaining = Math.max(0, remaining - text.length);
  }
  if (/\.pdf$/i.test(name)) {
    const url = URL.createObjectURL(file);
    try {
      const { task, pdf } = await loadLabPdf(url);
      const stop = () => { void task.destroy(); };
      signal.addEventListener("abort", stop, { once: true });
      try {
        signal.throwIfAborted();
        const doc = await pdf;
        for (let i=1; i<=Math.min(100,doc.numPages) && remaining; i++) {
          signal.throwIfAborted();
          const page = await doc.getPage(i);
          const content = await page.getTextContent();
          let y: number | undefined;
          keep(content.items.map(item => {
            if (!("str" in item)) return "";
            const line = y != null && Math.abs(y-item.transform[5]) > 3;
            y = item.transform[5];
            return (line ? "\n" : " ") + item.str;
          }).join(""));
          page.cleanup();
        }
        if (pages.length < doc.numPages) limited = true;
      } finally {
        signal.removeEventListener("abort", stop);
        await task.destroy();
      }
    } finally { URL.revokeObjectURL(url); }
  } else if (/\.xlsx$/i.test(name)) {
    const XLSX = (await import("xlsx")).default;
    const book = XLSX.read(await file.arrayBuffer(), { sheetRows: 5000 });
    signal.throwIfAborted();
    for (const sheet of book.SheetNames.slice(0,12)) {
      const cells = book.Sheets[sheet];
      if (!cells) { limited = true; continue; }
      if (cells["!fullref"] && cells["!fullref"] !== cells["!ref"]) limited = true;
      const lines = new Map<number, string[]>();
      for (const key of Object.keys(cells)) {
        if (key.startsWith("!")) continue;
        const cell = cells[key];
        if (cell.f) limited = true;
        const { r, c } = XLSX.utils.decode_cell(key);
        if (c > 100 || r >= 5000) { limited = true; continue; }
        const values = lines.get(r) ?? [];
        const symbol = cell.w?.match(/[$£€]|USD|GBP|EUR/i)?.[0] ?? "";
        values[c] = cell.t === "n" ? Number(cell.v).toFixed(2) + symbol : String(cell.w ?? cell.v ?? "");
        lines.set(r, values);
      }
      // DPGF client layout. Read raw cells (quantities can have three decimals).
      for (const r of lines.keys()) {
        const get = (c: number) => cells[XLSX.utils.encode_cell({r,c})];
        const amount = (c: number) => get(c)?.t === "n" ? Math.round(get(c).v * 100) : undefined;
        if (typeof get(1)?.v !== "string" || (get(2)?.t !== "n" && get(4)?.t !== "n" && get(5)?.t !== "n")) continue;
        rows.push({ number: String(get(0)?.v ?? "").trim(), label: get(1).v, quantity: get(2)?.t === "n" ? get(2).v : undefined,
          pu: amount(4), gross: amount(5), position: sheet + " · ligne " + (r+1) });
      }
      keep([...lines].sort(([a],[b]) => a-b).map(([,row]) => row.join(" ").trim()).join("\n"));
      if (!remaining) break;
    }
    if (pages.length < book.SheetNames.length) limited = true;
  } else throw new Error("Sélectionnez un PDF ou un classeur XLSX.");
  return { name, pages, limited, rows };
}
