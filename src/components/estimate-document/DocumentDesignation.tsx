import { DOCUMENT_MENTIONS, steelGradeParts, type DocumentMention } from "@/lib/estimates/document-mention";

export function designationText(title: string) {
  const parts = steelGradeParts(title);
  return parts ? <>{parts.before}<strong>{parts.grade}</strong>{parts.after}</> : title;
}

export function DocumentDesignation({ mention, title }: { mention?: DocumentMention; title: string }) {
  if (!mention) return designationText(title);
  const { label, ...style } = DOCUMENT_MENTIONS[mention];
  return (
    <span className="flex flex-wrap items-start gap-x-2 gap-y-1">
      <span className="print-color-adjust max-w-full rounded-tag border px-1 text-xs font-bold"
        style={style}>{label}</span>
      {" "}<span className="min-w-0 flex-[1_1_7rem] wrap-anywhere">{designationText(title)}</span>
    </span>
  );
}
