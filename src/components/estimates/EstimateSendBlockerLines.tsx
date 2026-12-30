"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import type { SendBlockerLine, SendBlockerTarget } from "@/lib/estimates/send-blockers";

const LINK_CLASS = "font-medium text-primary underline underline-offset-2";
type ShowLine = (id: string) => boolean;
type LineTarget = Extract<SendBlockerTarget, { kind: "lines" }>;

function LineLink({ line, versionId, onShowLine, disabled, className = LINK_CLASS, title, children }: {
  line: SendBlockerLine; versionId: string; onShowLine?: ShowLine; disabled?: boolean; className?: string; title?: string;
  children?: ReactNode;
}) {
  return (
    <Link
      className={className}
      title={title}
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
      {!hasInlineTitles ? (
        <p>
          {target.lines.map((line, index) => (
            <span key={line.id}>
              {index > 0 ? ", " : null}
              <LineLink line={line} versionId={versionId} onShowLine={onShowLine} disabled={disabled} />
            </span>
          ))}
          {target.more > 0 ? ` et ${target.more} ${target.more > 1 ? "autres" : "autre"}` : null}
        </p>
      ) : null}
      {/* A title above is already the way to its line. */}
      {hasInlineTitles ? (
        <LineLink line={firstLine} versionId={versionId} onShowLine={onShowLine} disabled={disabled}>Corriger dans l&apos;éditeur</LineLink>
      ) : null}
    </div>
  );
}

/** How many lines a blocker names. */
export function sendBlockerLineCount(target: LineTarget) {
  return target.lines.length + target.more;
}

/** A dense row's single action: the first of the lines the blocker names (TI-855); the row's title counts them. */
export function EstimateSendBlockerLineScope({ target, versionId, onShowLine }: {
  target: LineTarget; versionId: string; onShowLine?: ShowLine;
}) {
  const firstLine = target.lines[0];
  if (!firstLine) return null;
  return (
    <LineLink line={firstLine} versionId={versionId} onShowLine={onShowLine} title={firstLine.title}
      className={buttonVariants({ variant: "outline", size: "sm" })}>
      {sendBlockerLineCount(target) > 1 ? "Voir la première" : "Voir la ligne"}
      <ChevronRightIcon aria-hidden="true" />
    </LineLink>
  );
}
