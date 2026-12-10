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
 * already open. Unheld (the workshop's search, read whole at once), a PDF is let go as soon as no reading uses it: no more
 * than three PDFs are open at once, however many the takeoff has.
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
/** An opened PDF, with how many readings are using it: one in use is let go only once its last reading is done. */
type Reader = { url: string; task: Promise<PlanPdfLoadingTask>; users: number };
type Store = {
  snapshot: PlanSearchIndexSnapshot; listeners: Set<() => void>; asked: Set<string>; reading: number;
  /** The PDFs kept open, by their key; how many screens hold the store. */
  readers: Map<string, Reader>; holders: number;
};

const destroy = (reader: Reader) => void reader.task.then((task) => task.destroy(), () => undefined);

/** The PDFs of a store no screen holds, let go once no reading uses them (one in use goes when its reading is done). */
function letGo(store: Store) {
  if (store.holders > 0) return;
  store.readers.forEach((reader, pdfKey) => {
    if (reader.users > 0) return;
    store.readers.delete(pdfKey);
    destroy(reader);
  });
}

/** The PDF `pdfKey` at `url`, taken for one reading: the one already open if it is the same, else opened. One of another
 * address is no longer kept, and is let go once no reading uses it. */
function takeReader(store: Store, pdfKey: string, url: string): Reader {
  const kept = store.readers.get(pdfKey);
  if (kept?.url === url) {
    kept.users += 1;
    return kept;
  }
  if (kept) {
    store.readers.delete(pdfKey);
    if (kept.users === 0) destroy(kept);
  }
  const task = import("@/lib/takeoff/plan-pdf-client").then(({ openPlanPdf }) => openPlanPdf(url));
  const reader = { url, task, users: 1 };
  store.readers.set(pdfKey, reader);
  return reader;
}

/** A reading done with its PDF: let go when no reading uses it any more and it is not kept, or no screen holds the store. */
function giveBack(store: Store, pdfKey: string, reader: Reader) {
  reader.users -= 1;
  if (reader.users > 0) return;
  const kept = store.readers.get(pdfKey) === reader;
  if (kept && store.holders > 0) return;
  if (kept) store.readers.delete(pdfKey);
  destroy(reader);
}

/** A PDF that could not be read is not kept: it is opened again when asked again (and let go when its readings are done). */
function forget(store: Store, pdfKey: string, reader: Reader | null) {
  if (reader && store.readers.get(pdfKey) === reader) store.readers.delete(pdfKey);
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
      let reader: Reader | null = null;
      try {
        const url = await sheets[0].url();
        if (!url) {
          fail(sheets);
          continue;
        }
        reader = takeReader(store, sheets[0].pdfKey, url);
        const task = await reader.task;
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
        forget(store, sheets[0].pdfKey, reader);
        fail(sheets.filter((sheet) => !read.has(sheet.sheetId)));
      } finally {
        if (reader) giveBack(store, sheets[0].pdfKey, reader);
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
