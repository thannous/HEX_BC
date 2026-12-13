import type { PdfPageState } from "../usePdfPage";
import { indexPlanSheet, releasePlanSearchGrid, type PlanSearchSheetIndex } from "@/lib/takeoff/plan-search";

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
  borrowText?: PdfPageState["borrowText"];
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
  cancelOnLeave: Set<() => void>;
};

const destroy = (reader: Reader) => void reader.task.then((task) => task.destroy()).catch(() => undefined);

function releaseGrids(store: Store) {
  if (!store.reading && !store.holders && !store.listeners.size) {
    store.snapshot.indexes.forEach(releasePlanSearchGrid);
  }
}

/** The PDFs of a store no screen holds, let go once no reading uses them (one in use goes when its reading is done). */
function letGo(store: Store) {
  releaseGrids(store);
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
      reading: 0, readers: new Map(), holders: 0, cancelOnLeave: new Set() };
    // Only browser tabs revisit a reading. Server renders have no PDF reader
    // and must not retain an empty store for every plan seen by the process.
    if (typeof window !== "undefined") stores.set(key, store);
  }
  const current = store;
  const update = (change: (snapshot: PlanSearchIndexSnapshot) => PlanSearchIndexSnapshot) => {
    current.snapshot = change(current.snapshot);
    current.listeners.forEach((listener) => listener());
  };
  return {
    subscribe: (listener: () => void) => {
      current.listeners.add(listener);
      return () => {
        current.listeners.delete(listener);
        releaseGrids(current);
      };
    },
    snapshot: () => current.snapshot,
    /** Keeps the PDFs this store opens until the release it returns (an effect's cleanup), for the pages read later. */
    hold: () => {
      current.holders += 1;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        if (--current.holders === 0) current.cancelOnLeave.forEach(cancel => cancel());
        letGo(current);
      };
    },
    /** Reads the sheets' text not asked for yet in this store; a sheet asked again is not read again. */
    start: (sources: readonly PlanSearchSource[]) => {
      const fresh = sources.filter((source) => !current.asked.has(source.sheetId));
      if (!fresh.length) return;
      // Only a detail screen lends its document. A standalone workshop
      // search reads every requested sheet without holding the store.
      const owner = fresh.some(s => s.borrowText) ? new AbortController() : null;
      if (owner && !current.holders) return;
      const cancel = () => {
        if (!owner || owner.signal.aborted) return;
        owner.abort();
        // Clear unfinished requests now, before a returning viewer starts.
        for (const { sheetId } of fresh) {
          if (!current.snapshot.indexes.has(sheetId) && !current.snapshot.failed.has(sheetId))
            current.asked.delete(sheetId);
        }
      };
      if (owner) current.cancelOnLeave.add(cancel);
      fresh.forEach((source) => current.asked.add(source.sheetId));
      current.reading += 1;
      update((snapshot) => ({ ...snapshot, running: true }));
      void indexSources(fresh, update, current, owner?.signal).finally(() => {
        current.cancelOnLeave.delete(cancel);
        current.reading -= 1;
        update((snapshot) => ({ ...snapshot, running: current.reading > 0 }));
        letGo(current);
      });
    },
  };
}

// pdf.js may never settle a page or text request when its worker stops.
// Release each listener on success too, even over thousands of pages.
function whileOpen<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

async function indexSources(sources: readonly PlanSearchSource[], update: (change: (snapshot: PlanSearchIndexSnapshot) => PlanSearchIndexSnapshot) => void,
  store: Store, signal?: AbortSignal) {
  const started = performance.now();
  const byPdf = new Map<string, PlanSearchSource[]>();
  for (const source of sources) {
    const sheets = byPdf.get(source.pdfKey);
    if (sheets) sheets.push(source);
    else byPdf.set(source.pdfKey, [source]);
  }
  const queue = [...byPdf.values()];
  const read = new Set<string>();
  const fail = (sheets: readonly PlanSearchSource[]) =>
    update((snapshot) => ({ ...snapshot, failed: new Set([...snapshot.failed, ...sheets.map((sheet) => sheet.sheetId)]) }));
  const worker = async () => {
    for (let sheets = queue.shift(); sheets; sheets = queue.shift()) {
      let reader: Reader | null = null;
      let loan: ReturnType<NonNullable<PlanSearchSource["borrowText"]>> | undefined;
      try {
        const { readPlanTexts } = await whileOpen(import("@/lib/takeoff/plan-pdf-client"), signal);
        signal?.throwIfAborted();
        const url = await whileOpen(sheets[0].url(), signal);
        signal?.throwIfAborted();
        if (!url) {
          fail(sheets);
          continue;
        }
        loan = sheets[0].borrowText?.(sheets[0].pdfKey);
        const borrowed = loan && await whileOpen(loan, signal);
        signal?.throwIfAborted();
        let task: PlanPdfLoadingTask;
        if (borrowed) {
          task = borrowed.task;
        } else {
          reader = takeReader(store, sheets[0].pdfKey, url);
          task = await whileOpen(reader.task, signal);
        }
        const document = await whileOpen(task.promise, signal);
        for (const sheet of sheets) {
          try {
            signal?.throwIfAborted();
            const page = await whileOpen(document.getPage(sheet.page), signal);
            signal?.throwIfAborted();
            const { texts, width, height } = await whileOpen(readPlanTexts(page, task), signal);
            signal?.throwIfAborted();
            // The viewer owns its page and the operation bounds recorded on it.
            if (!borrowed) page.cleanup();
            const index = indexPlanSheet(sheet.sheetId, texts, { width, height });
            read.add(sheet.sheetId);
            update((snapshot) => ({ ...snapshot, indexes: new Map(snapshot.indexes).set(sheet.sheetId, index) }));
          } catch {
            if (signal?.aborted) return;
            read.add(sheet.sheetId);
            fail([sheet]);
          }
        }
      } catch {
        forget(store, sheets[0].pdfKey, reader);
        if (signal?.aborted) return;
        fail(sheets.filter((sheet) => !read.has(sheet.sheetId)));
      } finally {
        // A loan granted after the abort must also be returned.
        void loan?.then(item => item?.release(), () => undefined);
        if (reader) {
          if (signal?.aborted) forget(store, sheets[0].pdfKey, reader);
          giveBack(store, sheets[0].pdfKey, reader);
        }
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(PDFS_AT_ONCE, queue.length) }, worker));
  } finally {
    // A sheet neither read nor failed (the reader itself could not load) is one the search could not read. The time is
    // said once every sheet of the store is read: a reading of one sheet is no reading of the whole.
    if (!signal?.aborted) update((snapshot) => {
      const failed = new Set([...snapshot.failed, ...sources.filter((source) => !snapshot.indexes.has(source.sheetId)).map((source) => source.sheetId)]);
      const whole = snapshot.indexes.size + [...failed].filter((sheetId) => !snapshot.indexes.has(sheetId)).length >= snapshot.total;
      return { ...snapshot, failed, ms: whole ? Math.round(performance.now() - started) : snapshot.ms };
    });
  }
}
