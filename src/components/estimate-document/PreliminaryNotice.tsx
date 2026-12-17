import { PRELIMINARY_DOCUMENT_TEXT, PRELIMINARY_TITLE } from "@/lib/estimates/preliminary";

export function PreliminaryNotice() {
  return <div role="note" className="my-2 shrink-0 break-inside-avoid border-l-4 border-red-700 bg-red-50 px-4 py-2 text-red-800 [print-color-adjust:exact]">
    <p className="text-lg font-bold">{PRELIMINARY_TITLE}</p>
    <p className="text-sm font-semibold">{PRELIMINARY_DOCUMENT_TEXT}</p>
  </div>;
}
