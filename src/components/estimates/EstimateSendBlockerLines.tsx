"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import type { SendBlockerLine, SendBlockerTarget } from "@/lib/estimates/send-blockers";

const LINK_CLASS = "font-medium text-primary underline underline-offset-2";
type ShowLine = (id: string) => boolean;
type LineTarget = Extract<SendBlockerTarget, { kind: "lines" }>;

function LineLink({ line, versionId, onShowLine, disabled, children }: {
  line: SendBlockerLine; versionId: string; onShowLine?: ShowLine; disabled?: boolean; children?: ReactNode;
}) {
  return (
    <Link
      className={LINK_CLASS}
      href={`/dashboard/estimates/${versionId}/edit?focusItemId=${encodeURIComponent(line.id)}`}
      prefetch={false}
      aria-disabled={disabled || undefined}
      onClick={(event) => {
        if (disabled) {
          event.preventDefault();
          return;
        }
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (onShowLine?.(line.id)) event.preventDefault();
      }}
    >
      {children ?? line.title}
    </Link>
  );
}

export function EstimateSendBlockerLines({ target, versionId, onShowLine, disabled, hasInlineTitles = false }: {
  target: LineTarget; versionId: string; onShowLine?: ShowLine; disabled?: boolean; hasInlineTitles?: boolean;
}) {
  const firstLine = target.lines[0];
  if (!firstLine) return null;
  return (
    <div className="mt-2 space-y-1 text-xs text-foreground-secondary">
      {!hasInlineTitles || target.more > 0 ? (
        <p>
          {!hasInlineTitles ? target.lines.map((line, index) => (
            <span key={line.id}>
              {index > 0 ? ", " : null}
              <LineLink line={line} versionId={versionId} onShowLine={onShowLine} disabled={disabled} />
            </span>
          )) : null}
          {target.more > 0 ? `${hasInlineTitles ? "" : " "}et ${target.more} ${target.more > 1 ? "autres" : "autre"}` : null}
        </p>
      ) : null}
      <LineLink line={firstLine} versionId={versionId} onShowLine={onShowLine} disabled={disabled}>Corriger dans l’éditeur</LineLink>
    </div>
  );
}
