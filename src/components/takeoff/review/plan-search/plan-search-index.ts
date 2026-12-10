import { indexPlanSheet, type PlanSearchSheetIndex } from "@/lib/takeoff/plan-search";

/**
 * The text index of a takeoff's sheets, read in the browser when the search is first opened and kept for the page's
 * life: the viewer is mounted again for each post, the index is not read again. Each PDF is opened once per reading, its
 * sheets' text layers read one after the other (pdf.js `getTextContent`, no rendering), three PDFs at a time. A store
 * may first be asked for one sheet (the poste detail's « Surbrillance du poste » reads the page shown alone): the
 * search opened later reads only the sheets not read yet.
 *
 * A store held by a screen (`hold`, the poste detail reading one page per page turned) keeps each PDF it opened, by its
 * key and address, until the last holder lets it go (another plan, the screen gone): a page turned is read from the PDF
 * already open. Unheld (the workshop's search, read whole at once), a PDF is let go once its reading ends.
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

/** An opened PDF (pdf.js's loading task), the client itself loaded only when a sheet is read. */
type PlanPdfLoadingTask = Awaited<ReturnType<typeof import("@/lib/takeoff/plan-pdf-client").openPlanPdf>>;
type Reader = { url: string; task: Promise<PlanPdfLoadingTask> };
type Store = {
  snapshot: PlanSearchIndexSnapshot; listeners: Set<() => void>; asked: Set<string>; reading: number;
  /** The PDFs open, by their key; how many screens hold the store. */
  readers: Map<string, Reader>; holders: number;
};

const destroy = (reader: Reader) => void reader.task.then((task) => task.destroy(), () => undefined);

/** The PDFs of a store no screen holds and no reading uses, let go. */
function letGo(store: Store) {
  if (store.holders > 0 || store.reading > 0) return;
  store.readers.forEach(destroy);
  store.readers.clear();
}

/** The PDF `pdfKey` at `url`, the one already open if it is the same, else opened (and one of another address let go). */
function readerOf(store: Store, pdfKey: string, url: string): Promise<PlanPdfLoadingTask> {
  const kept = store.readers.get(pdfKey);
  if (kept?.url === url) return kept.task;
  if (kept) destroy(kept);
  const task = import("@/lib/takeoff/plan-pdf-client").then(({ openPlanPdf }) => openPlanPdf(url));
  store.readers.set(pdfKey, { url, task });
  return task;
}

/** A PDF that could not be read is not kept: it is opened again when asked again. */
function forget(store: Store, pdfKey: string, task: Promise<PlanPdfLoadingTask> | null) {
  const kept = store.readers.get(pdfKey);
  if (!kept || kept.task !== task) return;
  store.readers.delete(pdfKey);
  destroy(kept);
}
const stores = new Map<string, Store>();

export function planSearchStore(key: string, total: number) {
  let store = stores.get(key);
  if (!store) {
    store = { snapshot: { indexes: new Map(), failed: new Set(), total, running: false, ms: null }, listeners: new Set(), asked: new Set(),
      reading: 0, readers: new Map(), holders: 0 };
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
    /** Keeps the PDFs this store opens until the release it returns (an effect's cleanup), for the pages read later. */
    hold: () => {
      current.holders += 1;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        current.holders -= 1;
        letGo(current);
      };
    },
    /** Reads the sheets' text not asked for yet in this store; a sheet asked again is not read again. */
    start: (sources: readonly PlanSearchSource[]) => {
      const fresh = sources.filter((source) => !current.asked.has(source.sheetId));
      if (!fresh.length) return;
      fresh.forEach((source) => current.asked.add(source.sheetId));
      current.reading += 1;
      update((snapshot) => ({ ...snapshot, running: true }));
      void indexSources(fresh, update, current).finally(() => {
        current.reading -= 1;
        update((snapshot) => ({ ...snapshot, running: current.reading > 0 }));
        letGo(current);
      });
    },
  };
}

async function indexSources(sources: readonly PlanSearchSource[], update: (change: (snapshot: PlanSearchIndexSnapshot) => PlanSearchIndexSnapshot) => void,
  store: Store) {
  const started = performance.now();
  const byPdf = new Map<string, PlanSearchSource[]>();
  for (const source of sources) byPdf.set(source.pdfKey, [...(byPdf.get(source.pdfKey) ?? []), source]);
  const queue = [...byPdf.values()];
  const read = new Set<string>();
  const fail = (sheets: readonly PlanSearchSource[]) =>
    update((snapshot) => ({ ...snapshot, failed: new Set([...snapshot.failed, ...sheets.map((sheet) => sheet.sheetId)]) }));
  const worker = async () => {
    for (let sheets = queue.shift(); sheets; sheets = queue.shift()) {
      const { readPlanTexts } = await import("@/lib/takeoff/plan-pdf-client");
      let opening: Promise<PlanPdfLoadingTask> | null = null;
      try {
        const url = await sheets[0].url();
        if (!url) {
          fail(sheets);
          continue;
        }
        opening = readerOf(store, sheets[0].pdfKey, url);
        const task = await opening;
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
        forget(store, sheets[0].pdfKey, opening);
        fail(sheets.filter((sheet) => !read.has(sheet.sheetId)));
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
