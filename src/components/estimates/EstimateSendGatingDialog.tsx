"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import { Loader2Icon, XIcon } from "lucide-react";

import { EstimatePdfDownloadButton } from "@/components/estimates/EstimatePdfDownloadButton";
import { EstimateSendBlockerActions, type SendBlockerNavigation } from "@/components/estimates/EstimateSendBlockerActions";
import { EstimateSendBlockerLines } from "@/components/estimates/EstimateSendBlockerLines";
import { UiText } from "@/components/i18n/ui-copy";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatEUR } from "@/lib/money";
import type { EstimateSendGatingFlag } from "@/lib/estimates/version-lifecycle-client";
import { OFFER_PROVISIONAL_QUANTITY_WARNING, OFFER_RESERVE_WARNING } from "@/lib/estimates/offer-choice";
import { provisionalMentionsOverflowMessage } from "@/lib/estimates/provisional-quantity";
import { buildSendBlockerRegisterHref, formatSendBlockerRegisterAction } from "@/lib/estimates/send-blocker-remedies";
import { isNeverForcedSendBlocker, presentClientSendBlockerFlags, SEND_GATING_CLEAR_MESSAGE, sendBlockerLineIds, type SendBlockerLine } from "@/lib/estimates/send-blockers";
import {
  ESTIMATE_STATUS_REASON_CODE_VALUES,
  ESTIMATE_STATUS_REASON_CODES,
  normalizeStatusReason,
  statusReasonError,
  type EstimateStatusReason,
  type EstimateStatusReasonCode,
} from "@/lib/estimates/status-reason";
import {
  ESTIMATE_READINESS_CATEGORY_LABELS,
  resolveEstimateReadinessCategoryFromGatingFlagKey,
} from "@/lib/estimates/readiness";
import type { EstimateSendGatingLine, EstimateSendGatingReserveLine } from "@/lib/estimates/offer-choice-lines";
import type { EstimateEditorToolbarProps, EstimateSendGatingDialogProps } from "@/hooks/estimate-editor-view-props";

function formatFlagCount(count: number) {
  return `${count} point${count > 1 ? "s" : ""} à traiter`;
}

function parseRegisterEntries(flag: EstimateSendGatingFlag) {
  const details = flag.details ?? {};

  return Array.isArray(details.register_entries)
    ? details.register_entries
        .map((entry, index) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            return null;
          }

          const record = entry as Record<string, unknown>;
          const scopeLabel = typeof record.scopeLabel === "string" ? record.scopeLabel.trim() : "";
          const text = typeof record.text === "string" ? record.text.trim() : "";
          const href = typeof record.href === "string" ? record.href.trim() : "";
          const kind = typeof record.kind === "string" ? record.kind.trim() : "";

          if (!text) {
            return null;
          }

          return {
            key: `${flag.key}-register-entry-${index}`,
            label: scopeLabel ? `${scopeLabel}: ${text}` : text,
            href: href || null,
            kind: kind || null,
          };
        })
        .filter(
          (
            entry
          ): entry is {
            key: string;
            label: string;
            href: string | null;
            kind: string | null;
          } => entry !== null
        )
    : [];
}

const INLINE_LINE_DETAILS = new Set(["excluded_without_reason", "offer_reserve_declared",
  "provisional_quantity_mention_missing", "takeoff_hypothesis_without_mention", "offer_choice_unreadable"]);
/** These flags describe actions on each server-checked row, including rows the editor has yet to load. */
function resolveInlineLines(
  flag: EstimateSendGatingFlag, versionId: string, lines: readonly SendBlockerLine[],
): SendBlockerLine[] {
  const remaining = new Set(sendBlockerLineIds(flag.itemIds, versionId));
  const known = lines.filter(({ id }) => remaining.delete(id));
  return [
    ...known.map(({ id, title }) => ({ id, title: title.trim() || "Ligne sans titre" })),
    ...Array.from(remaining, (id) => ({ id, title: "Ligne sans titre" })),
  ];
}

function renderFlagDetails(flag: EstimateSendGatingFlag) {
  const details = flag.details ?? {};
  const detailsLines: Array<{
    key: string;
    text: string;
    href?: string | null;
  }> = [];
  const stalePriceDays = details.stale_price_days;
  const marginMode = details.margin_mode;
  const marginTiersCount = details.margin_tiers_count;
  const totalHtCents = details.total_ht_cents;
  const budgetCeilingHtCents = details.budget_ceiling_ht_cents;
  const registerEntries = parseRegisterEntries(flag);
  const rules = details.violations ?? details.unavailable_signals;
  const ruleViolations = Array.isArray(rules)
    ? rules
        .map((entry) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            return null;
          }
          const record = entry as Record<string, unknown>;
          const message = record.message;
          if (typeof message === "string" && message.trim().length > 0) {
            return message.trim();
          }
          return null;
        })
        .filter((entry): entry is string => entry !== null)
    : [];

  if (typeof stalePriceDays === "number") {
    detailsLines.push({
      key: "stale-price-days",
      text: `Seuil d'obsolescence : ${stalePriceDays} jour(s).`,
    });
  }
  if (typeof marginMode === "string") {
    detailsLines.push({
      key: "margin-mode",
      text: `Mode de marge : ${marginMode}.`,
    });
  }
  if (typeof marginTiersCount === "number") {
    detailsLines.push({
      key: "margin-tiers-count",
      text: `Tranches configurées : ${marginTiersCount}.`,
    });
  }
  if (typeof totalHtCents === "number") {
    detailsLines.push({
      key: "total-ht",
      text: `Total HT courant : ${formatEUR(totalHtCents)}.`,
    });
  }
  if (typeof budgetCeilingHtCents === "number") {
    detailsLines.push({
      key: "budget-ceiling-ht",
      text: `Plafond budget HT : ${formatEUR(budgetCeilingHtCents)}.`,
    });
  }
  if (ruleViolations.length > 0) {
    ruleViolations.slice(0, 3).forEach((message, index) => {
      detailsLines.push({
        key: `rule-violation-${index}`,
        text: `Règle : ${message}`,
      });
    });
    if (ruleViolations.length > 3) {
      detailsLines.push({
        key: "rule-violation-overflow",
        text: `…${ruleViolations.length - 3} règle(s) supplémentaire(s).`,
      });
    }
  }
  if (registerEntries.length > 0) {
    const registerEntryPrefix = flag.category === "documents" ? "Documents" : "Registre";
    registerEntries.slice(0, 3).forEach((entry) => {
      detailsLines.push({
        key: entry.key,
        text: `${registerEntryPrefix}: ${entry.label}`,
        href: entry.href,
      });
    });
    if (registerEntries.length > 3) {
      detailsLines.push({
        key: "register-entry-overflow",
        text: `…${registerEntries.length - 3} entrée(s) de registre supplémentaire(s).`,
      });
    }
  }
  if (detailsLines.length === 0) return null;

  return (
    <ul className="mt-1 list-disc pl-4 text-xs text-foreground-secondary">
      {detailsLines.map((line) => (
        <li key={line.key}>
          {line.href ? (
            <Link
              href={line.href}
              className="text-primary underline underline-offset-2"
            >
              {line.text}
            </Link>
          ) : (
            line.text
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * TI-682, lot C (D11, D25): one line excluded after « Non chiffrée » without its internal reason, entered on the spot.
 * The checks are the database's (statusReasonError); the reason never reaches the client.
 */
function StatusReasonEntry({
  line,
  disabled,
  onSave,
}: {
  line: EstimateSendGatingLine;
  disabled: boolean;
  onSave?: (itemId: string, reason: EstimateStatusReason) => Promise<unknown> | void;
}) {
  const id = useId();
  const [code, setCode] = useState<EstimateStatusReasonCode | "">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const save = async () => {
    if (!onSave) return;
    if (!code) {
      setError("Choisissez un motif.");
      return;
    }
    const message = statusReasonError({ code, note });
    if (message) {
      setError(message);
      return;
    }
    setError(null);
    setIsSaving(true);
    try {
      const saved = await onSave(line.id, normalizeStatusReason({ code, note }));
      if (saved === false) setError("Impossible d’enregistrer le motif. Réessayez après avoir actualisé le devis.");
    } finally {
      setIsSaving(false);
    }
  };
  return (
    <li className="rounded-control bg-surface px-2 py-2" data-testid="estimate-send-gating-status-reason-line">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-foreground">{line.title}</span>
        <Badge variant="outline" size="sm">{line.statusLabel}</Badge>
      </div>
      {onSave ? (
        <div className="mt-2 grid gap-2">
          <NativeSelect
            id={`${id}-code`}
            size="sm"
            aria-label={`Motif interne pour ${line.title}`}
            value={code}
            disabled={disabled || isSaving}
            onChange={(event) => setCode(event.target.value as EstimateStatusReasonCode | "")}
          >
            <option value="">Choisir un motif</option>
            {ESTIMATE_STATUS_REASON_CODE_VALUES.map((value) => (
              <option key={value} value={value}>{ESTIMATE_STATUS_REASON_CODES[value]}</option>
            ))}
          </NativeSelect>
          <textarea
            className="estimate-input min-h-14 w-full text-xs"
            aria-label={`Précision du motif pour ${line.title}`}
            placeholder={code === "other" ? "Précision obligatoire (10 à 500 caractères)" : "Précision facultative (10 à 500 caractères)"}
            value={note}
            maxLength={2000}
            disabled={disabled || isSaving}
            onChange={(event) => setNote(event.target.value)}
          />
          {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
          <div>
            <Button
              variant="outline"
              size="sm"
              aria-label={`Enregistrer le motif de ${line.title}`}
              disabled={disabled || isSaving}
              onClick={() => void save()}
            >
              Enregistrer le motif
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

function renderStatusReasonEntries(
  orderedLines: readonly SendBlockerLine[],
  lines: readonly EstimateSendGatingLine[],
  disabled: boolean,
  onSave?: (itemId: string, reason: EstimateStatusReason) => Promise<unknown> | void,
) {
  if (orderedLines.length === 0) return null;
  const byId = new Map(lines.map((line) => [line.id, line]));
  return (
    <div className="mt-2">
      <p className="mb-2 text-xs text-muted-foreground">
        Ce motif est interne : il n&apos;est jamais transmis au client.
      </p>
      <ul className="space-y-2">
        {orderedLines.map((line) => (
          <StatusReasonEntry
            key={line.id}
            line={{ ...line, statusLabel: byId.get(line.id)?.statusLabel ?? "" }}
            disabled={disabled}
            onSave={onSave}
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * TI-682, lot C, PR 4 (D10, D28): the written reserves. The issuer reads each reserved line with the basis an
 * administrator declared (the tool records it, it cannot verify it); a reserve with empty limits is written, not forced.
 */
function renderReserveEntries(
  flag: EstimateSendGatingFlag,
  orderedLines: readonly SendBlockerLine[],
  lines: readonly EstimateSendGatingReserveLine[],
  disabled: boolean,
  onInsert?: () => void,
) {
  const byId = new Map(lines.map((line) => [line.id, line]));
  // TI-682, lot C, PR 5: a sentence of the limits no current line asks; the issuer rereads the text.
  if (flag.key === "provisional_quantity_mention_stale") {
    return onInsert ? (
      <div className="mt-2">
        <Button variant="outline" size="sm" disabled={disabled} onClick={onInsert}>
          Relire les précisions
        </Button>
      </div>
    ) : null;
  }
  // TI-682, lot C: the lines whose declared choice the tool cannot read back, by title; an administrator declares it again.
  if (flag.key === "offer_choice_unreadable") {
    return (
      <ul className="mt-2 space-y-2">
        {orderedLines.map((line) => (
          <li key={line.id} className="rounded-control bg-surface px-2 py-2" data-testid="estimate-send-gating-unreadable-choice-line">
            <span className="block text-xs font-medium text-foreground">{line.title}</span>
          </li>
        ))}
      </ul>
    );
  }
  // TI-682, lot C, PR 5: each provisional quantity with the sentence its line asks today; the hypotheses nobody declared.
  if (flag.key === "provisional_quantity_mention_missing" || flag.key === "takeoff_hypothesis_without_mention") {
    const missing = flag.key === "provisional_quantity_mention_missing";
    const overflow = missing ? (flag.details?.limits_overflow as { missing_characters?: unknown } | undefined) : undefined;
    const missingCharacters = typeof overflow?.missing_characters === "number" ? overflow.missing_characters : 0;
    return (
      <div className="mt-2">
        {missingCharacters > 0 ? (
          <p className="mb-2 text-xs font-medium text-danger" data-testid="estimate-send-gating-provisional-overflow">
            {provisionalMentionsOverflowMessage(missingCharacters, "send")}
          </p>
        ) : null}
        {missing ? <p className="mb-2 text-xs text-warning">{OFFER_PROVISIONAL_QUANTITY_WARNING}</p> : null}
        <ul className="space-y-2">
          {orderedLines.map(({ id, title }) => {
            const description = byId.get(id)?.description;
            return (
              <li key={id} className="rounded-control bg-surface px-2 py-2" data-testid={missing
                ? "estimate-send-gating-provisional-line" : "estimate-send-gating-hypothesis-line"}>
                <span className="block text-xs font-medium text-foreground">{title}</span>
                {missing && description ? <span className="block text-xs text-foreground-secondary">{description}</span> : null}
              </li>
            );
          })}
        </ul>
        {missing && onInsert ? (
          <Button className="mt-2" variant="outline" size="sm" disabled={disabled} onClick={onInsert}>
            Rédiger les précisions
          </Button>
        ) : null}
      </div>
    );
  }
  if (flag.key !== "offer_reserve_declared" && flag.key !== "offer_limits_required") return null;
  if (flag.key === "offer_limits_required") {
    return onInsert ? (
      <div className="mt-2">
        <Button variant="outline" size="sm" disabled={disabled} onClick={onInsert}>
          Rédiger les précisions
        </Button>
      </div>
    ) : null;
  }
  return (
    <div className="mt-2">
      <p className="mb-2 text-xs text-warning">{OFFER_RESERVE_WARNING}</p>
      <ul className="space-y-2">
        {orderedLines.map(({ id, title }) => {
          const description = byId.get(id)?.description;
          return (
            <li key={id} className="rounded-control bg-surface px-2 py-2" data-testid="estimate-send-gating-reserve-line">
              <span className="block text-xs font-medium text-foreground">{title}</span>
              {description ? <span className="block text-xs text-foreground-secondary">{description}</span> : null}
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs text-muted-foreground">
        La base et le motif restent internes : le client lit « Non chiffrée » sur la ligne et vos précisions.
      </p>
    </div>
  );
}

type PdfActions = Pick<EstimateEditorToolbarProps, "onBeforeGeneratePdf" | "onPdfPrepared" | "onPdfReady">;

function renderFlags(
  flags: EstimateSendGatingFlag[],
  { onShowLine, isSubmitting, navigation, pdf, ...scope }: Parameters<typeof presentClientSendBlockerFlags>[1] & {
    navigation: SendBlockerNavigation;
    pdf: PdfActions;
    onShowLine?: (itemId: string) => boolean;
    isSubmitting: boolean;
  },
  statusReason?: {
    lines: readonly EstimateSendGatingLine[];
    disabled: boolean;
    onSave?: (itemId: string, reason: EstimateStatusReason) => Promise<unknown> | void;
  },
  reserves?: {
    lines: readonly EstimateSendGatingReserveLine[];
    disabled: boolean;
    onInsert?: () => void;
  },
) {
  const { projectId, versionId } = scope;
  const presented = presentClientSendBlockerFlags(flags, scope);
  return (
    <ul className="space-y-2 text-sm">
      {flags.map((flag, index) => (
        (() => {
          const registerAction = formatSendBlockerRegisterAction(flag);
          const hasFocusedRegisterLinks = parseRegisterEntries(flag).some(
            (entry) => entry.href
          );
          const registerHref = projectId ? buildSendBlockerRegisterHref(projectId, flag) : null;
          const category =
            flag.category ?? resolveEstimateReadinessCategoryFromGatingFlagKey(flag.key);

          const target = presented[index]?.target;
          const lineTarget = target?.kind === "lines" ? target : null;
          const hasInlineTitles = !!(statusReason || reserves) && INLINE_LINE_DETAILS.has(flag.key);
          const inlineLines = hasInlineTitles ? resolveInlineLines(flag, versionId, scope.lines) : [];
          return (
            <li
              key={`${flag.key}-${flag.severity}-${index}`}
              className="rounded-control border border-border bg-surface-subtle px-4 py-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-foreground">
                    <UiText value={flag.label} />
                  </span>
                  <Badge variant="outline" size="sm">
                    {ESTIMATE_READINESS_CATEGORY_LABELS[category]}
                  </Badge>
                </div>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                  <span className="text-xs text-muted-foreground">{formatFlagCount(flag.count)}</span>
                  <EstimateSendBlockerActions flag={flag} versionId={versionId} projectId={projectId}
                    disabled={isSubmitting} {...navigation} />
                  {category === "pdf" && !isSubmitting && (
                    <EstimatePdfDownloadButton versionId={versionId} versionStatus="draft"
                      className="self-start" label="Générer le PDF" onBeforeGenerate={pdf.onBeforeGeneratePdf}
                      onPrepared={pdf.onPdfPrepared} onSuccess={pdf.onPdfReady} />
                  )}
                </div>
              </div>
              <p className="mt-1 text-xs text-foreground-secondary">
                <UiText value={flag.description} />
              </p>
              {renderFlagDetails(flag)}
              {statusReason && flag.key === "excluded_without_reason"
                ? renderStatusReasonEntries(inlineLines, statusReason.lines, statusReason.disabled, statusReason.onSave)
                : null}
              {reserves ? renderReserveEntries(flag, inlineLines, reserves.lines, reserves.disabled, reserves.onInsert) : null}
              {lineTarget ? (
                <EstimateSendBlockerLines
                  target={lineTarget}
                  versionId={versionId}
                  onShowLine={onShowLine}
                  disabled={isSubmitting}
                  hasInlineTitles={hasInlineTitles}
                />
              ) : null}
              {registerAction ? (
                <div className="mt-2 rounded-control bg-surface px-2 py-2">
                  <p className="text-xs font-medium text-primary">
                    {registerAction}
                  </p>
                  {registerHref && !hasFocusedRegisterLinks ? (
                    <Link
                      href={registerHref}
                      className="mt-2 inline-flex text-xs font-medium text-primary underline underline-offset-2"
                    >
                      Ouvrir le registre affaire
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })()
      ))}
    </ul>
  );
}

export function EstimateGateDetails({
  flags, versionId, projectId, lines, navigation, refresh,
}: {
  flags: EstimateSendGatingFlag[];
  versionId: string;
  projectId: string;
  lines: readonly SendBlockerLine[];
  navigation: SendBlockerNavigation;
  refresh(): void;
}) {
  return renderFlags(flags, {
    versionId, projectId, lines, isSubmitting: false, navigation, pdf: { onPdfReady: refresh },
  });
}

export function EstimateSendGatingDialog({
  isOpen,
  isSubmitting,
  phaseLabel,
  blockingFlags,
  warningFlags,
  canForce,
  projectId = null,
  versionId,
  sendBlockerLines,
  onShowLine,
  statusReasonLines = [],
  onSaveStatusReason,
  reserveLines = [],
  onOpenLimits,
  onOpenSettings,
  onOpenVersionZero,
  onBeforeGeneratePdf,
  onPdfPrepared,
  onPdfReady,
  onClose,
  onConfirm,
  onForceConfirm,
  onReviewBeforeSend,
  reviewDisabled,
}: Readonly<EstimateSendGatingDialogProps & SendBlockerNavigation & PdfActions & { onReviewBeforeSend?(): void; reviewDisabled?: boolean }>) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const showingLine = useRef(false);
  const lineScope = {
    projectId, versionId, lines: sendBlockerLines, isSubmitting,
    navigation: {
      onOpenSettings: onOpenSettings && ((section) => { onClose(); onOpenSettings(section); }),
      onOpenVersionZero: onOpenVersionZero && (() => { onClose(); onOpenVersionZero(); }),
    } satisfies SendBlockerNavigation,
    pdf: {
      onBeforeGeneratePdf, onPdfPrepared,
      onPdfReady: () => { onClose(); onPdfReady?.(); },
    },
    onShowLine(itemId: string) {
      if (!onShowLine?.(itemId)) return false;
      showingLine.current = true;
      return true;
    },
  };

  const hasBlocking = blockingFlags.length > 0;
  const hasWarnings = warningFlags.length > 0;
  const canConfirmWithoutForce = !hasBlocking;
  // TI-682 (D25): a « Non chiffrée » line is classified before sending, and a line excluded after it says why
  // (lot C); the server refuses any override meanwhile.
  const hasNotForceable = blockingFlags.some((flag) => isNeverForcedSendBlocker(flag.key));
  const hasNotPricedToClassify = blockingFlags.some((flag) => flag.key === "not_priced_unclassified");
  const hasExcludedWithoutReason = blockingFlags.some((flag) => flag.key === "excluded_without_reason");
  const hasLimitsRequired = blockingFlags.some((flag) => flag.key === "offer_limits_required");
  const hasProvisionalMentionMissing = blockingFlags.some((flag) => flag.key === "provisional_quantity_mention_missing");
  const reserves = { lines: reserveLines, disabled: isSubmitting, onInsert: onOpenLimits };

  return (
    <Dialog
      open={isOpen}
      closeOnOutsidePress={!isSubmitting}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onClose();
      }}
    >
      <DialogContent
        size="lg"
        showCloseButton={false}
        initialFocus={closeButtonRef}
        finalFocus={() => !showingLine.current}
      >
        <DialogHeader>
          <DialogTitle>Vérification avant envoi</DialogTitle>
          <DialogDescription>
            Traitez les points bloquants avant de passer la version en statut envoyé.
          </DialogDescription>
        </DialogHeader>
        <Button
          ref={closeButtonRef}
          variant="ghost"
          size="icon-sm"
          className="absolute top-3 right-3 sm:top-4 sm:right-4"
          aria-label="Fermer"
          onClick={onClose}
          disabled={isSubmitting}
        >
          <XIcon aria-hidden="true" />
        </Button>

        {phaseLabel ? (
          <Alert variant="info" hideIcon>
            <span className="flex items-center gap-4">
              <Loader2Icon aria-hidden="true" className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
              <span>{phaseLabel}</span>
            </span>
          </Alert>
        ) : null}

        <DialogBody>
          {onReviewBeforeSend && (
            <div className="flex flex-wrap items-center gap-2" data-agent-confirm="">
              <Button type="button" variant="outline" disabled={isSubmitting || reviewDisabled}
                onClick={() => { onClose(); onReviewBeforeSend(); }}>
                Revue de fin d’étude
              </Button>
              <span className="text-xs text-muted-foreground">
                {reviewDisabled ? "Enregistrez le devis pour lancer la revue." : "Facultatif · aucun envoi au client"}
              </span>
            </div>
          )}
          {hasBlocking ? (
            <section aria-labelledby="estimate-send-gating-blocking">
              <h3 id="estimate-send-gating-blocking" className="mb-1 text-sm font-semibold text-danger">
                Bloquants ({blockingFlags.length})
              </h3>
              <p className="mb-2 text-xs text-muted-foreground">
                Tant qu&apos;un point bloquant subsiste, l&apos;envoi au client reste en attente.
              </p>
              {renderFlags(blockingFlags, lineScope, {
                lines: statusReasonLines,
                disabled: isSubmitting,
                onSave: onSaveStatusReason,
              }, reserves)}
              {hasNotPricedToClassify ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  Une ligne qui ne peut pas être chiffrée aujourd&apos;hui peut partir « Non chiffrée » si l&apos;offre le dit : un administrateur déclare la réserve sur la ligne (bouton « Réserve »).
                </p>
              ) : null}
              {hasNotPricedToClassify && canForce ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  Les lignes non chiffrées se classent avant l&apos;envoi : le forçage n&apos;est pas proposé tant qu&apos;il en reste.
                </p>
              ) : null}
              {hasExcludedWithoutReason && canForce ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  Les lignes exclues après « Non chiffrée » se justifient avant l&apos;envoi : le forçage n&apos;est pas proposé tant qu&apos;un motif manque.
                </p>
              ) : null}
              {hasLimitsRequired && canForce ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  Une offre qui réserve des lignes dit par écrit ce qu&apos;elle ne chiffre pas : le forçage n&apos;est pas proposé tant que les précisions sont vides.
                </p>
              ) : null}
              {hasProvisionalMentionMissing && canForce ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  Une quantité provisionnelle se dit au client : le forçage n&apos;est pas proposé tant que sa phrase manque aux précisions.
                </p>
              ) : null}
            </section>
          ) : null}
          {hasWarnings ? (
            <section aria-labelledby="estimate-send-gating-warnings">
              <h3 id="estimate-send-gating-warnings" className="mb-1 text-sm font-semibold text-warning">
                Avertissements ({warningFlags.length})
              </h3>
              <p className="mb-2 text-xs text-muted-foreground">
                Ces signaux n&apos;interdisent pas toujours l&apos;envoi, mais ils doivent être assumés explicitement.
              </p>
              {renderFlags(warningFlags, lineScope, undefined, reserves)}
            </section>
          ) : null}
          {!hasBlocking && !hasWarnings ? (
            <Alert variant="success">
              <AlertDescription>{SEND_GATING_CLEAR_MESSAGE}</AlertDescription>
            </Alert>
          ) : null}
        </DialogBody>

        <DialogFooter>
          <Button variant="outline" size="lg" onClick={onClose} disabled={isSubmitting}>
            Annuler
          </Button>
          {hasBlocking && canForce && !hasNotForceable ? (
            <Button variant="danger" size="lg" onClick={onForceConfirm} disabled={isSubmitting}>
              Forcer l&apos;envoi
            </Button>
          ) : null}
          <Button
            variant="primary"
            size="lg"
            onClick={onConfirm}
            disabled={isSubmitting || !canConfirmWithoutForce}
          >
            Envoyer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
