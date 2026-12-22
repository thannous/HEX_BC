import { renderCommercialEstimatePdf } from "@/components/estimate-document/CommercialEstimateDocument";

import { EstimatePdfRefusal } from "./commercial-pdf-refusal";

export type CommercialPdfInput = Parameters<typeof renderCommercialEstimatePdf>[0];
export type CommercialPdfRequest = { id: number; input: CommercialPdfInput };
export type CommercialPdfAnswer =
  | { id: number; ok: true; bytes: Uint8Array<ArrayBuffer> }
  | { id: number; ok: false; refused: boolean; message: string };

export type CommercialPdfPort = {
  postMessage(value: CommercialPdfAnswer, transfer: ArrayBuffer[]): void;
  on(event: "message", listener: (request: CommercialPdfRequest) => void): unknown;
};

/** What the PDF thread does (commercial-pdf-thread-server.ts): lay out each offer it receives and answer with its bytes. */
export function serveCommercialPdf(port: CommercialPdfPort) {
  port.on("message", ({ id, input }) => void renderCommercialEstimatePdf(input).then(
    (pdf) => {
      const bytes = new Uint8Array(pdf);
      port.postMessage({ id, ok: true, bytes }, [bytes.buffer]);
    },
    (error: unknown) => port.postMessage({ id, ok: false, refused: error instanceof EstimatePdfRefusal,
      message: error instanceof Error ? error.message : String(error) }, [])));
}
