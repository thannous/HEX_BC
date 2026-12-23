import "server-only";

import { createVectorDocumentReader, extractVectorPage, type VectorPageExtraction } from "./extraction";

// Limit what stays alive between two reads, independently of the size allowed for one page. A process that holds PDFium
// and pdf.js peaks at 135 to 140 MB on a page of a few strokes, 150 to 190 MB on one of some thousands.
const REUSE_RSS_LIMIT_KB = 192 * 1024;

/** Sequential pages of the same PDF, within one operation. Close before moving to the next operation. */
export function boundedVectorDocument(bytes: Uint8Array, pageLimit: number) {
  let reader: ReturnType<typeof createVectorDocumentReader> | undefined;
  let pages = 0;
  let stopping: Promise<void> | undefined;
  let busy = false;
  let closed = false;

  function release() {
    if (reader) {
      stopping = reader.close();
      reader = undefined;
      pages = 0;
    }
    return stopping;
  }

  const extract: typeof extractVectorPage = async (target, page, options) => {
    if (closed) throw new Error("La lecture du document est terminée.");
    // A concurrent call must not interrupt a read or attach its page to a different PDF.
    if (busy) return extractVectorPage(target, page, options);
    busy = true;
    try {
      if (target !== bytes) {
        await release();
        if (closed) throw new Error("La lecture du document est terminée.");
        return await extractVectorPage(target, page, options);
      }
      reader ??= createVectorDocumentReader(bytes);
      let result: VectorPageExtraction | undefined;
      try {
        result = await reader.read(page, options);
        return result;
      } finally {
        // Wait for a failed or heavy process to exit before budgeting another page.
        if (!result || ++pages >= pageLimit || result.pages === 1 || result.memory.max_rss_kb >= REUSE_RSS_LIMIT_KB) {
          await release();
        }
      }
    } finally {
      busy = false;
    }
  };

  async function close() {
    closed = true;
    await release();
  }
  return { extract, close };
}
