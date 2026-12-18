import { PRELIMINARY_DOCUMENT_TEXT, PRELIMINARY_LABEL, PRELIMINARY_STATUS } from "@/lib/estimates/preliminary";

export function PreliminaryNotice() {
  return <div role="note" className="mb-4 break-inside-avoid text-center text-sm [print-color-adjust:exact]">
    <p className="font-semibold text-red-800">{PRELIMINARY_LABEL} · {PRELIMINARY_STATUS}</p>
    <p className="mt-1 whitespace-pre-line text-xs">{PRELIMINARY_DOCUMENT_TEXT}</p>
  </div>;
}
