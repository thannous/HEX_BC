"use client";

import Link from "next/link";

import { EstimateSendBlockerActions, type SendBlockerNavigation } from "@/components/estimates/EstimateSendBlockerActions";
import { EstimateSendBlockerLineScope, EstimateSendBlockerLines } from "@/components/estimates/EstimateSendBlockerLines";
import { UiText } from "@/components/i18n/ui-copy";
import { EstimatePdfDownloadButton } from "@/components/estimates/EstimatePdfDownloadButton";
import { buttonVariants } from "@/components/ui/button";
import type { EstimateEditorData } from "@/lib/estimates/editor-read-contracts";
import type { DisplaySendBlocker } from "@/lib/estimates/send-blocker-display";
import type { EstimateSendGatingFlag } from "@/lib/estimates/version-lifecycle-client";
import { resolveEstimateReadinessCategoryFromGatingFlagKey } from "@/lib/estimates/readiness";
import { buildSendBlockerRegisterHref, formatSendBlockerRegisterAction } from "@/lib/estimates/send-blocker-remedies";
import { isNeverForcedSendBlocker, presentClientSendBlockerFlags, type SendBlockerLine } from "@/lib/estimates/send-blockers";
import type { EstimateStatus } from "@/lib/estimates/status";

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
  /**
   * The list opens on demand: the editor's alert keeps one line whatever its blockers, so the grid under it never moves
   * when a write adds or lifts one (V3E20, V3E21, bulk-edit undo).
   */
  collapsible?: boolean;
  /**
   * Each blocker as one row, its name beside what lifts it, without title or sentence: the finalisation panel already
   * says the send is blocked (TI-855).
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
  if (unforceable.length === 0) return "Un administrateur peut aussi forcer l’envoi.";
  const one = unforceable.length === 1;
  if (unforceable.length === flags.length) {
    return one
      ? "Aucun forçage ne la laisse partir : elle se corrige dans le devis."
      : "Aucun forçage ne les laisse partir : elles se corrigent dans le devis.";
  }
  return `Un administrateur peut forcer l’envoi, sauf pour ${unforceable.map((flag) => `« ${flag.label} »`).join(", ")} : aucun forçage ne ${one ? "la" : "les"} laisse partir.`;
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

type DisplayProps = Omit<EstimateSendBlockersProps, "flags" | "lines"> & { flags: readonly DisplaySendBlocker[] };

export function EstimateSendBlockerList({
  flags,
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
  if (dense) {
    return (
      <ul className="divide-y divide-border" aria-label="Points bloquant l’envoi" data-testid="estimate-finalization-blockers">
        {flags.map((flag, index) => {
          const category = flag.category ?? resolveEstimateReadinessCategoryFromGatingFlagKey(flag.key);
          const { target } = flag;
          return (
            <li key={`${flag.key}-${index}`} title={flag.description} data-blocker={flag.key}
              className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
              <span className="min-w-0 text-sm font-medium text-foreground">
                <UiText value={flag.label} />
                {/* The description stays out of sight on a row this short; it is still read out. */}
                <span className="sr-only"> : <UiText value={flag.description} /></span>
              </span>
              {target?.kind === "lines" ? (
                <EstimateSendBlockerLineScope target={target} versionId={versionId} onShowLine={onShowLine} />
              ) : category === "pdf" ? (
                readOnly ? null : (
                  <EstimatePdfDownloadButton versionId={versionId} versionStatus={versionStatus} className="h-9" label="Générer le PDF"
                    onBeforeGenerate={onBeforeGeneratePdf} onPrepared={onPdfPrepared} onSuccess={() => onPdfReady?.()} />
                )
              ) : formatSendBlockerRegisterAction(flag) ? (
                projectId ? (
                  <Link href={buildSendBlockerRegisterHref(projectId, flag)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                    Registre affaire
                  </Link>
                ) : null
              ) : (
                <div className="flex flex-wrap justify-end gap-2 empty:hidden">
                  <EstimateSendBlockerActions flag={flag} versionId={versionId} projectId={projectId}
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
  const title = count === 1 ? "Un point bloque l’envoi." : `${count} points bloquent l’envoi.`;
  const list = (
    <>
      <ul className="space-y-2" aria-label="Points bloquant l’envoi">
        {flags.map((flag, index) => {
          const category = flag.category ?? resolveEstimateReadinessCategoryFromGatingFlagKey(flag.key);
          const registerAction = formatSendBlockerRegisterAction(flag);
          const { target } = flag;
          return (
            <li key={`${flag.key}-${index}`} className="rounded-control border border-border bg-surface px-4 py-2 text-foreground">
              <p className="text-sm font-semibold">
                <UiText value={flag.label} />
              </p>
              <p className="mt-1 text-xs text-foreground-secondary"><UiText value={flag.description} /></p>
              {category === "pdf" ? (
                <div className="mt-2">
                  <EstimatePdfDownloadButton
                    versionId={versionId}
                    versionStatus={versionStatus}
                    className="self-start"
                    label="Générer le PDF"
                    onBeforeGenerate={onBeforeGeneratePdf}
                    onPrepared={onPdfPrepared}
                    onSuccess={() => onPdfReady?.()}
                  />
                </div>
              ) : registerAction ? (
                <div className="mt-2 space-y-1">
                  <p className="text-xs font-medium text-primary">{registerAction}</p>
                  {projectId ? (
                    <Link href={buildSendBlockerRegisterHref(projectId, flag)} className={LINK_CLASS}>
                      Ouvrir le registre affaire
                    </Link>
                  ) : null}
                </div>
              ) : target?.kind === "lines" ? (
                <EstimateSendBlockerLines target={target} versionId={versionId} onShowLine={onShowLine} />
              ) : (
                <div className="mt-2 flex flex-wrap gap-2 empty:hidden">
                  <EstimateSendBlockerActions flag={flag} versionId={versionId} projectId={projectId}
                    onOpenSettings={onOpenSettings} onOpenVersionZero={onOpenVersionZero} />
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
      <details className="group" data-testid="estimate-send-blockers">
        <summary className="cursor-pointer list-none">
          <span className="font-medium">{title}</span>{" "}
          <span className="text-xs font-medium underline underline-offset-2 group-open:hidden">Voir le détail</span>
          <span className="hidden text-xs font-medium underline underline-offset-2 group-open:inline">Masquer le détail</span>
        </summary>
        <div className="mt-2 space-y-2">{list}</div>
      </details>
    );
  }
  return (
    <div className="space-y-2" data-testid="estimate-send-blockers">
      <p className="font-medium">{title}</p>
      {list}
    </div>
  );
}
