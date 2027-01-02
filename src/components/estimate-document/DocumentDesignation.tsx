import { DOCUMENT_MENTIONS, type DocumentMention } from "@/lib/estimates/document-mention";

export function DocumentDesignation({ mention, title }: { mention?: DocumentMention; title: string }) {
  if (!mention) return title;
  const { label, color } = DOCUMENT_MENTIONS[mention];
  return (
    <span className="flex flex-wrap items-start gap-x-2 gap-y-1">
      <span className="print-color-adjust max-w-full rounded-sm border border-current bg-white px-1.5 text-[0.85em] font-bold"
        style={{ color }}>{label}</span>
      {" "}<span className="min-w-0 flex-[1_1_7rem] wrap-anywhere">{title}</span>
    </span>
  );
}
