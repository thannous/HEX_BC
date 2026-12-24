"use client";

import { useEffect, useInsertionEffect, useLayoutEffect, useRef } from "react";

/** The A4 sheet in CSS pixels: 210 mm at 96 dpi. */
const SHEET_WIDTH = 794;

/**
 * An example of the purchase order, read whole beside its settings: the A4 sheet is scaled down to the room it has.
 * The document measures its own rows to end its pages, when it renders, once the fonts are read and before a print: the
 * sheet stands at its real size each time, so that its pages and its print are those of a real order. An order that is
 * read or filled in keeps its real width (OrderDocumentViewport).
 */
export function OrderDocumentPreview({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  const frame = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);

  function realSize() {
    sheet.current?.style.removeProperty("--sheet-scale");
  }
  function fit() {
    const width = frame.current?.clientWidth;
    if (width) sheet.current?.style.setProperty("--sheet-scale", String(Math.min(1, width / SHEET_WIDTH)));
  }

  // Before the document's own layout effect, then after its read of the fonts, asked just before this one.
  useInsertionEffect(realSize);
  useLayoutEffect(() => {
    void Promise.resolve(document.fonts?.ready).then(fit);
  });

  useEffect(() => {
    const node = frame.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    // The page takes its screen layout back on the frame after a print.
    const refit = () => requestAnimationFrame(fit);
    window.addEventListener("beforeprint", realSize, { capture: true });
    window.addEventListener("afterprint", refit);
    return () => {
      observer.disconnect();
      window.removeEventListener("beforeprint", realSize, { capture: true });
      window.removeEventListener("afterprint", refit);
    };
  }, []);

  return (
    <div ref={frame} role="region" aria-label={label} className="min-w-0 overflow-x-clip print:overflow-visible">
      <div ref={sheet} className="w-[210mm] pb-6 [zoom:var(--sheet-scale,1)] print:w-auto print:pb-0 print:[zoom:1]">
        {children}
      </div>
    </div>
  );
}
