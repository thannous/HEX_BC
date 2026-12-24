"use client";

import { useCallback, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { OneLine } from "@/components/ui/one-line";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import { Textarea } from "@/components/ui/textarea";
import {
  detectAnomalies,
  ANOMALY_LABELS,
} from "@/components/takeoff/TakeoffReviewTable";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";
import { isControlPending } from "@/lib/takeoff/control-hold";
import { currentControlProof } from "@/lib/takeoff/item-recheck";
import { getTakeoffVerificationReadiness } from "@/lib/takeoff/guards";
import { formatItemQuantity } from "@/lib/takeoff/item-table-labels";
import { takeoffItemLocation } from "@/lib/takeoff/scope-location";
import { CONFIDENCE_LEVEL_LABELS, lineConfidence, type QuantityConfidenceLevel } from "@/lib/takeoff/quantity-review-policy";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { toNonEmptyString } from "@/lib/value-guards";

import "./review/takeoff-review-register.css";

// The shape of the sign tells the confidence levels apart without their colour; the word beside it names the level.
const CONFIDENCE_SIGN: Record<QuantityConfidenceLevel, StateSignKind> = { high: "validated", medium: "proposed", low: "blocking" };

type EvidencePanelProps = {
  item: ReviewItem;
  itemIndex: number;
  totalItems: number;
  onClose: () => void;
  onNavigate: (direction: "prev" | "next") => void;
  onUpdateEvidence: (itemId: string, evidence: string | null) => void;
  onUpdateSourcePage: (itemId: string, sourcePage: number | null) => void;
  onMarkVerified: (itemId: string) => void;
  requiresLocalizedProof?: boolean;
  readOnly?: boolean;
};

const SIGNED_DOCUMENT_URL_KEYS = [
  "signed_document_url",
  "source_signed_url",
  "source_document_url",
  "source_file_signed_url",
  "download_url",
  "signed_url",
] as const;

const SIGNED_DOCUMENT_NESTED_KEYS = [
  "source",
  "document",
  "signed_document",
  "source_document",
] as const;

const NESTED_URL_KEYS = [
  "signed_url",
  "signedUrl",
  "download_url",
  "downloadUrl",
  "url",
] as const;
function toSafeHttpUrl(value: unknown): string | null {
  const normalized = toNonEmptyString(value);
  if (!normalized) return null;

  try {
    const url = new URL(normalized);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return normalized;
  } catch {
    return null;
  }
}

function resolveSignedDocumentUrl(metadata: Record<string, unknown>): string | null {
  for (const key of SIGNED_DOCUMENT_URL_KEYS) {
    const directUrl = toSafeHttpUrl(metadata[key]);
    if (directUrl) return directUrl;
  }

  for (const containerKey of SIGNED_DOCUMENT_NESTED_KEYS) {
    const container = metadata[containerKey];
    if (!container || typeof container !== "object" || Array.isArray(container)) {
      continue;
    }
    const containerRecord = container as Record<string, unknown>;
    for (const nestedKey of NESTED_URL_KEYS) {
      const nestedUrl = toSafeHttpUrl(containerRecord[nestedKey]);
      if (nestedUrl) return nestedUrl;
    }
  }

  return null;
}

function buildSignedDocumentHref(url: string, sourcePage: number | null): string {
  if (!sourcePage || sourcePage < 1 || url.includes("#")) {
    return url;
  }

  try {
    const parsed = new URL(url);
    parsed.hash = `page=${sourcePage}`;
    return parsed.toString();
  } catch {
    return `${url}#page=${sourcePage}`;
  }
}

/**
 * Where the line sits on the plan, as far as it is known: its file and page, then the building, level and zone its rule
 * inputs, its quantity source, its designation or its file name name once (takeoffItemLocation). Nothing is guessed.
 */
function planLocationFacts(item: ReviewItem): DefinitionItem[] {
  const located = takeoffItemLocation({ designation: item.designation, source_file_name: item.source_file_name, metadata: item.metadata });
  const facts: DefinitionItem[] = [];
  if (item.source_file_name) facts.push({ term: "Plan", value: <OneLine>{item.source_file_name}</OneLine> });
  if (item.source_page !== null) facts.push({ term: "Page", value: String(item.source_page) });
  if (located.building) facts.push({ term: "Bâtiment", value: located.building });
  if (located.level) facts.push({ term: "Niveau", value: located.level });
  if (located.zone) facts.push({ term: "Zone", value: located.zone });
  return facts;
}

const INVALID_SOURCE_PAGE_MESSAGE =
  "Saisissez un numéro de page entier supérieur à 0.";

function getSourcePageError(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!/^\d+$/.test(trimmed) || Number(trimmed) < 1) {
    return INVALID_SOURCE_PAGE_MESSAGE;
  }
  return null;
}

export function EvidencePanel({
  item,
  itemIndex,
  totalItems,
  onClose,
  onNavigate,
  onUpdateEvidence,
  onUpdateSourcePage,
  onMarkVerified,
  requiresLocalizedProof = false,
  readOnly = false,
}: EvidencePanelProps) {
  // NOTE: Parent must render with key={item.id} to reset state on item change
  const [isEditing, setIsEditing] = useState(false);
  const { source, decision } = currentControlProof(item);
  const [editValue, setEditValue] = useState(source ?? "");
  const [editPageValue, setEditPageValue] = useState(
    item.source_page?.toString() ?? ""
  );
  const [pageError, setPageError] = useState<string | null>(null);
  const evidenceInputId = useId();
  const sourcePageInputId = useId();
  const sourcePageHelpId = useId();
  const sourcePageErrorId = useId();
  const verificationStatusId = useId();
  const quantityHeadingId = useId();
  const locationHeadingId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const hasInvalidSourcePage =
    requiresLocalizedProof && getSourcePageError(editPageValue) !== null;

  // Focus trap, Escape and focus restoration come from the Sheet (UI SDK dialog).
  // Escape is ignored while editing so an unsaved proof is not lost.
  const handleOpenChange = useCallback(
    (open: boolean, details: { reason: string; cancel: () => void }) => {
      if (open) return;
      if (isEditing && details.reason === "escape-key") {
        details.cancel();
        return;
      }
      onClose();
    },
    [isEditing, onClose]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isEditing) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        onNavigate("prev");
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        onNavigate("next");
      }
    },
    [isEditing, onNavigate]
  );

  const handleStartEdit = useCallback(() => {
    const focusOrigin = document.activeElement;
    setEditValue(source ?? "");
    setEditPageValue(item.source_page?.toString() ?? "");
    setPageError(null);
    setIsEditing(true);
    requestAnimationFrame(() => {
      const activeElement = document.activeElement;
      if (
        activeElement === focusOrigin ||
        activeElement === document.body ||
        activeElement === panelRef.current
      ) {
        textareaRef.current?.focus();
      }
    });
  }, [source, item.source_page]);

  const handleSaveEvidence = useCallback(() => {
    const trimmed = editValue.trim();
    const nextEvidence = trimmed.length > 0 ? trimmed : null;
    let nextSourcePage = item.source_page;

    if (requiresLocalizedProof) {
      const trimmedPage = editPageValue.trim();
      const nextPageError = getSourcePageError(editPageValue);
      if (nextPageError) {
        setPageError(nextPageError);
        return;
      }
      if (trimmedPage.length === 0) {
        nextSourcePage = null;
      } else {
        nextSourcePage = Number(trimmedPage);
      }
    }

    if (nextEvidence !== source) {
      onUpdateEvidence(item.id, nextEvidence);
    }
    if (requiresLocalizedProof && nextSourcePage !== item.source_page) {
      onUpdateSourcePage(item.id, nextSourcePage);
    }
    setPageError(null);
    setIsEditing(false);
  }, [
    editPageValue,
    editValue,
    source,
    item.id,
    item.source_page,
    onUpdateEvidence,
    onUpdateSourcePage,
    requiresLocalizedProof,
  ]);

  const handleCancelEdit = useCallback(() => {
    setEditValue(source ?? "");
    setEditPageValue(item.source_page?.toString() ?? "");
    setPageError(null);
    setIsEditing(false);
  }, [source, item.source_page]);

  const anomalies = detectAnomalies(item);
  const locationFacts = planLocationFacts(item);
  const confidence = lineConfidence(item);
  const signedDocumentUrl = resolveSignedDocumentUrl(item.metadata);
  const signedDocumentHref = signedDocumentUrl
    ? buildSignedDocumentHref(signedDocumentUrl, item.source_page)
    : null;
  const verificationReadiness = getTakeoffVerificationReadiness(item);
  const canVerify =
    !requiresLocalizedProof || verificationReadiness.canVerify;
  const hasInvalidRecordedVerification =
    requiresLocalizedProof && item.is_verified && !verificationReadiness.canVerify;

  return (
    <Sheet open onOpenChange={handleOpenChange}>
      <SheetContent
        ref={panelRef}
        side="right"
        showCloseButton={false}
        onKeyDown={handleKeyDown}
        className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md"
      >
        <div className="flex items-start justify-between gap-2 border-b border-border px-6 py-4">
          <div className="grid min-w-0 gap-1">
            <div className="review-card-heading justify-start">
              <SheetTitle className="text-lg font-semibold tracking-section">Preuve de la ligne</SheetTitle>
              <span className="typo-data text-muted-foreground">
                {itemIndex + 1}/{totalItems}
              </span>
            </div>
            <SheetDescription className="truncate text-xs">
              {item.designation || "Ligne sans désignation"}
            </SheetDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <IconButton
              label="Ligne précédente (flèche gauche)"
              icon={<ChevronLeftIcon aria-hidden="true" />}
              onClick={() => onNavigate("prev")}
              disabled={itemIndex === 0}
            />
            <IconButton
              label="Ligne suivante (flèche droite)"
              icon={<ChevronRightIcon aria-hidden="true" />}
              onClick={() => onNavigate("next")}
              disabled={itemIndex === totalItems - 1}
            />
            <SheetClose
              render={<Button variant="ghost" size="icon-sm" aria-label="Fermer (Échap)" />}
            >
              <XIcon aria-hidden="true" />
            </SheetClose>
          </div>
        </div>

        <div className="review-sections flex-1 content-start overflow-y-auto px-6 py-6">
          <section>
            <h3 className="review-subtitle">Désignation</h3>
            <p className="break-words text-sm text-foreground">
              {item.designation || <span className="italic text-muted-foreground">Vide</span>}
            </p>
          </section>

          {/* The figure the proof stands for, what « Valider cet item » signs: read as the item table reads it (3 decimals). */}
          <section aria-labelledby={quantityHeadingId}>
            <h3 id={quantityHeadingId} className="review-subtitle">Quantité</h3>
            <p className="typo-data text-sm text-foreground">{formatItemQuantity(item.quantity, item.unit)}</p>
          </section>

          <section>
            <h3 className="review-subtitle">Confiance</h3>
            <span className="review-state text-sm">
              <StateSign kind={CONFIDENCE_SIGN[confidence.level]} />
              {CONFIDENCE_LEVEL_LABELS[confidence.level]}
              {item.confidence === null ? " · non évaluée" : ""}
            </span>
            {confidence.reasons.length > 0 ? (
              <ul aria-label="Raisons du niveau de confiance" className="mt-2 list-disc space-y-1 pl-6 text-xs text-muted-foreground">
                {confidence.reasons.map((reason) => <li key={reason}>{reason}</li>)}
              </ul>
            ) : null}
          </section>

          <section aria-labelledby={locationHeadingId}>
            <h3 id={locationHeadingId} className="review-subtitle">Emplacement sur le plan</h3>
            {locationFacts.length > 0 ? (
              <DefinitionList items={locationFacts} />
            ) : (
              <p className="text-sm italic text-muted-foreground">Emplacement non renseigné.</p>
            )}
            {signedDocumentHref && (
              <a
                href={signedDocumentHref}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-flex text-sm font-medium text-primary underline-offset-4 hover:underline"
              >
                Ouvrir le document source
                <span className="sr-only"> (nouvel onglet)</span>
              </a>
            )}
          </section>

          {anomalies.length > 0 && (
            <section>
              <h3 className="review-subtitle review-state">
                <StateSign kind="proposed" />
                Anomalies détectées
              </h3>
              <ul className="list-disc space-y-1 pl-6 text-xs text-muted-foreground">
                {anomalies.map((a) => (
                  <li key={a}>{ANOMALY_LABELS[a]}</li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <div className="flex items-center justify-between gap-2">
              {isEditing && !readOnly ? (
                <label htmlFor={evidenceInputId} className="review-subtitle">
                  Preuve
                </label>
              ) : (
                <h3 className="review-subtitle">Preuve</h3>
              )}
              {!readOnly && !isEditing && (
                <Button variant="link" size="xs" onClick={handleStartEdit}>
                  {requiresLocalizedProof
                    ? "Modifier la preuve et la page"
                    : "Modifier"}
                </Button>
              )}
            </div>

            {decision && <div className="space-y-1">
              <p className="text-sm font-medium">{!item.is_excluded && item.quantity_entry_note ? "Calcul retenu" : "Dernier contrôle IA"}</p>
              <p className="whitespace-pre-wrap text-sm leading-relaxed">{decision}</p>
            </div>}
            {isEditing ? (
              <div className="mt-2 space-y-2">
                <Textarea
                  id={evidenceInputId}
                  ref={textareaRef}
                  name="takeoff-item-evidence"
                  className="text-sm"
                  rows={5}
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  maxLength={2000}
                  placeholder="Décrivez le fait observé dans le plan…"
                  autoComplete="off"
                />
                {requiresLocalizedProof ? (
                  <div>
                    <label
                      htmlFor={sourcePageInputId}
                      className="text-xs font-medium text-foreground-secondary"
                    >
                      Page source
                    </label>
                    <Input
                      id={sourcePageInputId}
                      name="takeoff-item-source-page"
                      type="number"
                      size="sm"
                      inputMode="numeric"
                      min={1}
                      step={1}
                      value={editPageValue}
                      onChange={(event) => {
                        const nextValue = event.target.value;
                        setEditPageValue(nextValue);
                        setPageError(getSourcePageError(nextValue));
                      }}
                      aria-invalid={pageError ? "true" : undefined}
                      aria-describedby={
                        pageError
                          ? `${sourcePageHelpId} ${sourcePageErrorId}`
                          : sourcePageHelpId
                      }
                      className="mt-1 w-28"
                      placeholder="Ex. 3"
                      autoComplete="off"
                    />
                    <p
                      id={sourcePageHelpId}
                      className="mt-1 text-xs text-muted-foreground"
                    >
                      Numéro de la page où cette quantité peut être contrôlée.
                    </p>
                    {pageError ? (
                      <p
                        id={sourcePageErrorId}
                        role="alert"
                        className="mt-1 text-xs font-medium text-danger"
                      >
                        {pageError}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="typo-data text-muted-foreground">
                    {editValue.length}/2000
                  </span>
                  <div className="review-actions">
                    <Button variant="ghost" size="sm" onClick={handleCancelEdit}>
                      Annuler
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={hasInvalidSourcePage}
                      onClick={handleSaveEvidence}
                    >
                      Sauvegarder
                    </Button>
                  </div>
                </div>
              </div>
            ) : source && source !== decision ? (
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                {decision && <span className="text-muted-foreground">Relevé initial · </span>}{source}
              </p>
            ) : decision ? null : (
              <p className="text-sm italic text-muted-foreground">
                Aucune preuve disponible.
              </p>
            )}
          </section>
        </div>

        {requiresLocalizedProof && !verificationReadiness.canVerify ? (
          <div
            id={verificationStatusId}
            className="review-note flex items-start gap-2 border-t border-border px-6 py-4 text-foreground"
            role="status"
          >
            <StateSign kind="proposed" className="mt-1" />
            <span>
              <span className="font-semibold">
                {item.is_verified ? "Validation à reprendre : " : "Validation impossible : "}
              </span>
              {verificationReadiness.message}
              {" "}
              Utilisez « Modifier la preuve et la page » pour compléter la source.
            </span>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-6 py-4">
          <span className="typo-meta">
            ← → naviguer · Échap fermer
          </span>

          {item.is_verified ? (
            <span className="review-state text-sm">
              <StateSign kind={hasInvalidRecordedVerification ? "proposed" : "validated"} />
              {hasInvalidRecordedVerification ? "Validation incomplète" : "Validé"}
            </span>
          ) : isControlPending(item) ? (
            <span className="text-sm">Contrôle en attente dans « Suivi des analyses ».</span>
          ) : readOnly ? null : (
            <Button
              variant="primary"
              size="lg"
              onClick={() => onMarkVerified(item.id)}
              disabled={!canVerify}
              aria-describedby={!canVerify ? verificationStatusId : undefined}
            >
              Valider cet item
            </Button>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
