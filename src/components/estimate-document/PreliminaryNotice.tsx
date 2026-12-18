import { PRELIMINARY_DOCUMENT_TEXT, PRELIMINARY_LABEL, PRELIMINARY_STATUS, PRELIMINARY_TITLE } from "@/lib/estimates/preliminary";

export function PreliminaryNotice({ templateA = false }: { templateA?: boolean }) {
  if (!templateA) return <div role="note" className="my-2 shrink-0 break-inside-avoid border-l-4 border-red-700 bg-red-50 px-4 py-2 text-red-800 [print-color-adjust:exact]">
    <p className="text-lg font-bold">{PRELIMINARY_TITLE}</p>
    <p className="text-sm font-semibold">{PRELIMINARY_DOCUMENT_TEXT.replace("\n", " ")}</p>
  </div>;
  return <div role="note" className="mb-4 break-inside-avoid text-center text-sm [print-color-adjust:exact]">
    <p className="font-semibold text-red-800">{PRELIMINARY_LABEL} · {PRELIMINARY_STATUS}</p>
    <p className="mt-1 whitespace-pre-line text-xs">{PRELIMINARY_DOCUMENT_TEXT}</p>
  </div>;
}
