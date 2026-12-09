import { indexPlanSheet, type PlanSearchSheetIndex } from "@/lib/takeoff/plan-search";

/**
 * The text index of a takeoff's sheets, read in the browser when the search is first opened and kept for the page's
 * life: the viewer is mounted again for each post, the index is not read again. Each PDF is opened once per reading, its
 * sheets' text layers read one after the other (pdf.js `getTextContent`, no rendering), three PDFs at a time. A store
 * may first be asked for one sheet (the poste detail's « Surbrillance du poste » reads the page shown alone): the
 * search opened later reads only the sheets not read yet.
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
  /** How long the reading that completed the index took, once every sheet is read (or failed). */
  ms: number | null;
};

const PDFS_AT_ONCE = 3;

type Store = { snapshot: PlanSearchIndexSnapshot; listeners: Set<() => void>; asked: Set<string>; reading: number };
const stores = new Map<string, Store>();

export function planSearchStore(key: string, total: number) {
  let store = stores.get(key);
  if (!store) {
    store = { snapshot: { indexes: new Map(), failed: new Set(), total, running: false, ms: null }, listeners: new Set(), asked: new Set(),
      reading: 0 };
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
    /** Reads the sheets' text not asked for yet in this store; a sheet asked again is not read again. */
    start: (sources: readonly PlanSearchSource[]) => {
      const fresh = sources.filter((source) => !current.asked.has(source.sheetId));
      if (!fresh.length) return;
      fresh.forEach((source) => current.asked.add(source.sheetId));
      current.reading += 1;
      update((snapshot) => ({ ...snapshot, running: true }));
      void indexSources(fresh, update).finally(() => {
        current.reading -= 1;
        update((snapshot) => ({ ...snapshot, running: current.reading > 0 }));
      });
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
    // A sheet neither read nor failed (the reader itself could not load) is one the search could not read. The time is
    // said once every sheet of the store is read: a reading of one sheet is no reading of the whole.
    update((snapshot) => {
      const failed = new Set([...snapshot.failed, ...sources.filter((source) => !snapshot.indexes.has(source.sheetId)).map((source) => source.sheetId)]);
      const whole = snapshot.indexes.size + [...failed].filter((sheetId) => !snapshot.indexes.has(sheetId)).length >= snapshot.total;
      return { ...snapshot, failed, ms: whole ? Math.round(performance.now() - started) : snapshot.ms };
    });
  }
}
