import { indexPlanSheet, type PlanSearchSheetIndex } from "@/lib/takeoff/plan-search";

/**
 * The text index of a takeoff's sheets, read in the browser when the search is first opened and kept for the page's
 * life: the viewer is mounted again for each post, the index is not read again. Each PDF is opened once, its sheets'
 * text layers read one after the other (pdf.js `getTextContent`, no rendering), three PDFs at a time.
 */

export type PlanSearchSource = {
  sheetId: string;
  /** The PDF the sheet is a page of: sheets of one PDF share it, and it is opened once. */
  pdfKey: string;
  page: number;
  url: () => Promise<string | null>;
};

export type PlanSearchIndexSnapshot = {
  indexes: ReadonlyMap<string, PlanSearchSheetIndex>;
  /** Sheets whose PDF could not be read. */
  failed: ReadonlySet<string>;
  total: number;
  running: boolean;
  /** How long the whole index took, once it is read. */
  ms: number | null;
};

const PDFS_AT_ONCE = 3;

type Store = { snapshot: PlanSearchIndexSnapshot; listeners: Set<() => void>; started: boolean };
const stores = new Map<string, Store>();

export function planSearchStore(key: string, total: number) {
  let store = stores.get(key);
  if (!store) {
    store = { snapshot: { indexes: new Map(), failed: new Set(), total, running: false, ms: null }, listeners: new Set(), started: false };
    stores.set(key, store);
  }
  const current = store;
  const update = (change: (snapshot: PlanSearchIndexSnapshot) => PlanSearchIndexSnapshot) => {
    current.snapshot = change(current.snapshot);
    current.listeners.forEach((listener) => listener());
  };
  return {
    subscribe: (listener: () => void) => {
      current.listeners.add(listener);
      return () => current.listeners.delete(listener);
    },
    snapshot: () => current.snapshot,
    /** Reads the sheets' text, once per store; a later call does nothing. */
    start: (sources: readonly PlanSearchSource[]) => {
      if (current.started) return;
      current.started = true;
      update((snapshot) => ({ ...snapshot, running: true }));
      void indexSources(sources, update).finally(() => update((snapshot) => ({ ...snapshot, running: false })));
    },
  };
}

async function indexSources(sources: readonly PlanSearchSource[], update: (change: (snapshot: PlanSearchIndexSnapshot) => PlanSearchIndexSnapshot) => void) {
  const started = performance.now();
  const byPdf = new Map<string, PlanSearchSource[]>();
  for (const source of sources) byPdf.set(source.pdfKey, [...(byPdf.get(source.pdfKey) ?? []), source]);
  const queue = [...byPdf.values()];
  const read = new Set<string>();
  const fail = (sheets: readonly PlanSearchSource[]) =>
    update((snapshot) => ({ ...snapshot, failed: new Set([...snapshot.failed, ...sheets.map((sheet) => sheet.sheetId)]) }));
  const worker = async () => {
    for (let sheets = queue.shift(); sheets; sheets = queue.shift()) {
      const { openPlanPdf, readPlanTexts } = await import("@/lib/takeoff/plan-pdf-client");
      let task: Awaited<ReturnType<typeof openPlanPdf>> | null = null;
      try {
        const url = await sheets[0].url();
        if (!url) {
          fail(sheets);
          continue;
        }
        task = await openPlanPdf(url);
        const document = await task.promise;
        for (const sheet of sheets) {
          try {
            const page = await document.getPage(sheet.page);
            const { texts, width, height } = await readPlanTexts(page, task);
            page.cleanup();
            const index = indexPlanSheet(sheet.sheetId, texts, { width, height });
            read.add(sheet.sheetId);
            update((snapshot) => ({ ...snapshot, indexes: new Map(snapshot.indexes).set(sheet.sheetId, index) }));
          } catch {
            read.add(sheet.sheetId);
            fail([sheet]);
          }
        }
      } catch {
        fail(sheets.filter((sheet) => !read.has(sheet.sheetId)));
      } finally {
        void task?.destroy();
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(PDFS_AT_ONCE, queue.length) }, worker));
  } finally {
    // A sheet neither read nor failed (the reader itself could not load) is one the search could not read.
    update((snapshot) => ({ ...snapshot, ms: Math.round(performance.now() - started),
      failed: new Set([...snapshot.failed, ...sources.filter((source) => !snapshot.indexes.has(source.sheetId)).map((source) => source.sheetId)]) }));
  }
}
