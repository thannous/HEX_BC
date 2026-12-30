"use client";

import Link from "next/link";
import { useState } from "react";
import { TriangleAlert, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger, PopoverTitle } from "@/components/ui/popover";

import { EstimateSendBlockerActions, type SendBlockerNavigation } from "@/components/estimates/EstimateSendBlockerActions";
import { EstimateSendBlockerLineScope, EstimateSendBlockerLines, sendBlockerLineCount } from "@/components/estimates/EstimateSendBlockerLines";
import { UiText } from "@/components/i18n/ui-copy";
import { EstimatePdfDownloadButton } from "@/components/estimates/EstimatePdfDownloadButton";
import { buttonVariants } from "@/components/ui/button";
import type { EstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import type { DisplaySendBlocker } from "@/lib/estimates/send-blocker-display";
import type { EstimateSendGatingFlag } from "@/lib/estimates/version-lifecycle-client";
import { resolveEstimateReadinessCategoryFromGatingFlagKey } from "@/lib/estimates/readiness";
import { buildSendBlockerRegisterHref, formatSendBlockerRegisterAction, readFlagExplanation, readRegisterInstruction } from "@/lib/estimates/send-blocker-remedies";
import { isNeverForcedSendBlocker, presentClientSendBlockerFlags, type SendBlockerLine } from "@/lib/estimates/send-blockers";
import type { EstimateStatus } from "@/lib/estimates/status";
import { plural } from "@/lib/text/plural";

const LINK_CLASS = "inline-flex text-xs font-medium text-primary underline underline-offset-2";

type EstimateSendBlockersProps = SendBlockerNavigation & {
  flags: readonly EstimateSendGatingFlag[];
  versionId: string;
  versionStatus: EstimateStatus;
  projectId?: string | null;
  lines: readonly SendBlockerLine[];
  onShowLine?: (itemId: string) => boolean;
  /** Shown after the list: whether an administrator may force the send, and for which blockers not. */
  showForceNote?: boolean;
  /** Compact access from the editor toolbar. */
  collapsible?: boolean;
  /**
   * Each blocker as one row, its name and description beside what lifts it, without a title: the owner of the list
   * already says the send is blocked (TI-855).
   */
  dense?: boolean;
  /**
   * With `dense`, the member's role cannot change the draft: what only leads somewhere stays (lines, register,
   * approvals), what writes goes (PDF generation, settings, V0 review).
   */
  readOnly?: boolean;
  onBeforeGeneratePdf?: () => Promise<boolean>;
  onPdfPrepared?: (data: EstimateEditorData) => void;
  /** The PDF is ready: the caller reads the send's preconditions again. */
  onPdfReady?: () => void;
};

function forceNote(flags: readonly DisplaySendBlocker[]) {
  const unforceable = flags.filter((flag) => isNeverForcedSendBlocker(flag.key));
  if (unforceable.length === 0) return "Un administrateur peut aussi forcer l'envoi.";
  if (unforceable.length === flags.length) return "Aucun forçage possible : à corriger dans le devis.";
  return `Un administrateur peut forcer l'envoi, sauf pour ${unforceable.map((flag) => `« ${flag.label} »`).join(", ")}.`;
}

/** How many points hold the send, said the same way wherever they are listed. */
export function sendBlockersTitle(count: number) {
  return count === 1 ? "Un point bloque l'envoi." : `${count} points bloquent l'envoi.`;
}

/**
 * Names each blocker of the send with its description and the action that lifts it (TI-691): « PDF absent » is not a
 * line, and a bare « des anomalies bloquantes » left the owner with nothing to correct.
 */
export function EstimateSendBlockers({ flags, lines, ...props }: Readonly<EstimateSendBlockersProps>) {
  const presented = presentClientSendBlockerFlags(flags, { versionId: props.versionId, projectId: props.projectId ?? null, lines });
  const display = flags.map((flag, index) => {
    const target = presented[index]?.target;
    return { ...flag, target: target?.kind === "lines" ? target : null };
  });
  return <EstimateSendBlockerList {...props} flags={display} />;
}

type DisplayProps = Omit<EstimateSendBlockersProps, "flags" | "lines"> & {
  flags: readonly DisplaySendBlocker[];
  /** The page's approval card, further down, says which rule waits: the list only leads to it. */
  approvalBelow?: boolean;
  /** With `approvalBelow`, nothing but the approval breaks the rules: no margin, no discount to look for. */
  approvalAlone?: boolean;
};

export function EstimateSendBlockerList({
  flags,
  approvalBelow = false,
  approvalAlone = false,
  versionId,
  versionStatus,
  projectId = null,
  onShowLine,
  onOpenSettings,
  onOpenVersionZero,
  showForceNote = false,
  collapsible = false,
  dense = false,
  readOnly = false,
  onBeforeGeneratePdf,
  onPdfPrepared,
  onPdfReady,
}: Readonly<DisplayProps>) {
  const [open, setOpen] = useState(false);
  const approvalIndex = approvalBelow ? flags.findIndex(flag => flag.key === "rule_violation") : -1;
  const approval = <a href="#approval" className={buttonVariants({ variant: "outline", size: "sm" })}>Voir l&apos;approbation</a>;
  if (dense) {
    return (
      <ul className="divide-y divide-border" aria-label="Points bloquant l'envoi" data-testid="estimate-finalization-blockers">
        {flags.map((flag, index) => {
          const category = flag.category ?? resolveEstimateReadinessCategoryFromGatingFlagKey(flag.key);
          const { target } = flag;
          const explanation = readFlagExplanation(flag, approvalAlone && index === approvalIndex);
          return (
            <li key={`${flag.key}-${index}`} data-blocker={flag.key}
              className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
              <div className="min-w-0 flex-1 basis-40">
                <p className="text-sm font-medium text-foreground">
                  <UiText value={flag.label} />
                  {target?.kind === "lines" ? <span className="font-normal text-foreground-secondary"> - {plural(sendBlockerLineCount(target), "ligne")}</span> : null}
                </p>
                {explanation ? <p className="mt-1 text-xs text-foreground-secondary"><UiText value={explanation} /></p> : null}
              </div>
              {target?.kind === "lines" ? (
                <EstimateSendBlockerLineScope target={target} versionId={versionId} onShowLine={onShowLine} />
              ) : category === "pdf" ? (
                readOnly ? null : (
                  <EstimatePdfDownloadButton versionId={versionId} versionStatus={versionStatus} className="h-9"
                    onBeforeGenerate={onBeforeGeneratePdf} onPrepared={onPdfPrepared} onSuccess={() => onPdfReady?.()} />
                )
              ) : formatSendBlockerRegisterAction(flag) ? (
                projectId ? (
                  <Link href={buildSendBlockerRegisterHref(projectId, flag)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                    Registre de l&apos;affaire
                  </Link>
                ) : null
              ) : (
                <div className="flex flex-wrap justify-end gap-2 empty:hidden">
                  {index === approvalIndex ? approval : null}
                  <EstimateSendBlockerActions flag={flag} versionId={versionId} projectId={projectId} validationShown={index === approvalIndex}
                    onOpenSettings={readOnly ? undefined : onOpenSettings}
                    onOpenVersionZero={readOnly ? undefined : onOpenVersionZero} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );
  }
  const count = flags.length;
  // The editor counts other warnings separately. Here only send blockers count.
  const title = sendBlockersTitle(count);
  const list = (
    <>
      <ul className="divide-y divide-border" aria-label="Points bloquant l'envoi">
        {flags.map((flag, index) => {
          const category = flag.category ?? resolveEstimateReadinessCategoryFromGatingFlagKey(flag.key);
          const registerAction = formatSendBlockerRegisterAction(flag);
          const instruction = readRegisterInstruction(registerAction, Boolean(projectId));
          const explanation = readFlagExplanation(flag, approvalAlone && index === approvalIndex);
          const { target } = flag;
          return (
            <li key={`${flag.key}-${index}`} className="py-2 text-foreground">
              <p className="text-sm font-semibold">
                <UiText value={flag.label} />
              </p>
              {explanation ? <p className="mt-1 text-xs text-foreground-secondary"><UiText value={explanation} /></p> : null}
              {category === "pdf" ? (
                <div className="mt-2">
                  <EstimatePdfDownloadButton
                    versionId={versionId}
                    versionStatus={versionStatus}
                    className="self-start"
                    onBeforeGenerate={onBeforeGeneratePdf}
                    onPrepared={onPdfPrepared}
                    onSuccess={() => onPdfReady?.()}
                  />
                </div>
              ) : registerAction ? (
                <div className="mt-2 space-y-1">
                  {instruction ? <p className="text-xs text-foreground-secondary">{instruction}</p> : null}
                  {projectId ? (
                    <Link href={buildSendBlockerRegisterHref(projectId, flag)} className={LINK_CLASS}>
                      Registre de l&apos;affaire
                    </Link>
                  ) : null}
                </div>
              ) : target?.kind === "lines" ? (
                <EstimateSendBlockerLines target={target} versionId={versionId} onShowLine={onShowLine && ((id) => { setOpen(false); return onShowLine(id); })} />
              ) : (
                <div className="mt-2 flex flex-wrap gap-2 empty:hidden">
                  {index === approvalIndex ? approval : null}
                  <EstimateSendBlockerActions flag={flag} versionId={versionId} projectId={projectId} validationShown={index === approvalIndex}
                    onOpenSettings={onOpenSettings && ((section) => { setOpen(false); onOpenSettings(section); })}
                    onOpenVersionZero={onOpenVersionZero && (() => { setOpen(false); onOpenVersionZero(); })} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {showForceNote ? <p className="text-xs">{forceNote(flags)}</p> : null}
    </>
  );
  if (collapsible) {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          data-testid="estimate-editor-alert-send-blocked"
          aria-label={count ? title : "Envoi bloqué"}
          title="Voir les points bloquants"
          className="inline-flex h-10 cursor-pointer items-center gap-1 rounded-control border border-warning/30 bg-warning/10 px-2 font-semibold tabular-nums text-warning hover:bg-warning/20"
        >
          <TriangleAlert size={16} aria-hidden="true" />
          {count || "?"}
          <ChevronDown size={14} aria-hidden="true" className={open ? "rotate-180" : undefined} />
        </PopoverTrigger>
        <PopoverContent align="end" className="max-h-[70dvh] w-96 max-w-[calc(100vw-2rem)] overflow-y-auto p-4" data-testid="estimate-send-blockers">
          <PopoverTitle>{count ? title : "Envoi bloqué"}</PopoverTitle>
          {count ? list : <p>Ouvrez « Finaliser » pour vérifier les points bloquants.</p>}
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <div className="space-y-2" data-testid="estimate-send-blockers">
      <p className="font-medium">{title}</p>
      {list}
    </div>
  );
}
