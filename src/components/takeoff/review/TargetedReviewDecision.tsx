"use client";

import Link from "next/link";
import type { RefObject } from "react";

import { quantityText } from "@/components/takeoff/review/QuantityEntryDialog";
import { TargetedReviewUnit } from "@/components/takeoff/review/TargetedReviewUnit";
import {
  hasToEnter, metres, reviewQuantityInput, targetedLineState, type TargetedLine,
} from "@/components/takeoff/review/targeted-review-entry";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import { workspaceContent } from "@/components/workspace";
import { exclusionReasonText } from "@/lib/takeoff/comparison-selection";
import { APPLY_GUARD_REASON_LABELS } from "@/lib/takeoff/guards";
import { isUndecidedHypothesis } from "@/lib/takeoff/hypothesis";
import { currentControlProof } from "@/lib/takeoff/item-recheck";
import { quantityEntryLabel } from "@/lib/takeoff/quantity-entry";
import { requiresEquippedSurface } from "@/lib/takeoff/quantity-policy";
import type { QuantityReductionTarget } from "@/lib/takeoff/quantity-reductions";
import { lineConfidence } from "@/lib/takeoff/quantity-review-policy";
import type { DetailScaleWarning } from "@/lib/takeoff/review-context-contracts";
import { TAKEOFF_RULE_LABELS, ZONE_OVERLAP_DIFFERENCE_LABELS } from "@/lib/takeoff/rules/labels";
import { acceptanceReasonRule } from "@/lib/takeoff/rules/verification";
import { TARGETED_REVIEW_CATEGORY_LABELS } from "@/lib/takeoff/targeted-review-filters";
import { acceptanceOf, zoneCoverageGuidance, type ZoneOverlapGuidance } from "@/lib/takeoff/targeted-review";
import { isAirDuctEvidence, isUnselectedVectorReading } from "@/lib/takeoff/vectors/alternatives";
import { cn } from "@/lib/utils";

import styles from "./targeted-review.module.css";

const CONFIDENCE_WORDS = { high: "élevée", medium: "moyenne", low: "faible" } as const;

/** A key on its button, as the detail screen shows it: the button names it with aria-keyshortcuts, so it is read once. */
function Key({ children }: Readonly<{ children: string }>) {
  return <kbd aria-hidden="true" className="font-mono text-micro font-normal opacity-70">{children}</kbd>;
}

export type TargetedReviewDecisionProps = {
  /** The line in focus; none: the panel says to choose one. */
  line: TargetedLine | null;
  /** Nothing loaded yet: the panel stays empty. */
  loaded: boolean;
  fromMeasure: boolean;
  /** Opened from a doubt of the drawing check: even accepted before, the line is to decide again. */
  isDoubted: boolean;
  level: string | null;
  guidance: ZoneOverlapGuidance | null;
  acceptance: ReturnType<typeof acceptanceOf> | null;
  detailScaleWarnings?: DetailScaleWarning["details"];
  busy: boolean;
  readOnly: boolean;
  showSourceEvidence: boolean;
  error: string | null;
  jobId: string;
  draft: string | null;
  quantityRef: RefObject<HTMLInputElement | null>;
  onDraft: (text: string) => void;
  onCancelEntry: () => void;
  /** The field lost the focus: an entry left unchanged ends (a field passed through by Tab keeps nothing). */
  onLeaveEntry: (text: string) => void;
  onSaveUnit: (unit: string) => Promise<boolean>;
  onCommit: () => void;
  onStartEntry: () => void;
  onExclude: () => void;
  onAccept: () => void;
  /** Includes the selected line without accepting its controls. */
  onInclude: () => void;
  onReduce: (quantity: number, target: QuantityReductionTarget) => void;
  onSelectPartner: (itemId: string) => void;
  partnerListed: (itemId: string) => boolean;
  partnerHref: (jobId: string, itemId: string) => string;
};

/**
 * The decision on the line in focus, in the « Décision » panel: its quantity as the panel's key figure, its facts, why
 * it is to review, the Z1/Z2 duplicate and the enlarged plans' coverage with their withdrawals, then the decisions
 * pinned at the panel's foot with their keys (E, Q, I, V). The keys act from the list too; none is the screen's ink.
 */
export function TargetedReviewDecision(props: Readonly<TargetedReviewDecisionProps>) {
  const { line, loaded } = props;
  return (
    <section aria-label="Décision sur la ligne" className={styles.decision}>
      {line ? <LineDecision key={line.item.id} {...props} line={line} />
        : <p className={cn(styles.decisionEmpty, "text-sm text-muted-foreground")}>{loaded ? "Choisissez une ligne à revoir." : null}</p>}
    </section>
  );
}

function LineDecision({ line, fromMeasure, isDoubted, level, guidance, acceptance, detailScaleWarnings, busy, readOnly, showSourceEvidence, error, jobId,
  draft, quantityRef, onDraft, onCancelEntry, onLeaveEntry, onSaveUnit, onCommit, onStartEntry, onExclude, onAccept, onInclude, onReduce,
  onSelectPartner, partnerListed, partnerHref }: Readonly<TargetedReviewDecisionProps & { line: TargetedLine }>) {
  const { item } = line;
  const { source, decision } = currentControlProof(item);
  const proof = item.quantity_entry_category ? source : decision || source;
  const toEnter = line.rule_failures.some((failure) => failure.rule === "non_observable") || hasToEnter(item);
  const equipped = requiresEquippedSurface(item);
  const quantity = reviewQuantityInput(item);
  const otherReasons = line.reasons.filter((reason) => reason !== "rule_failed");
  const hypothesis = isUndecidedHypothesis(item);
  const alternative = isUnselectedVectorReading(item);
  // A reading not retained is excluded: nothing of it is counted, so no coverage is asked of it.
  const coverage = alternative ? null : zoneCoverageGuidance(item);
  const disabled = busy || readOnly;
  // A line still to include has no control to accept yet: « Accepter » comes back once it is included. An evidence line,
  // which no decision includes, keeps the button and why it is refused.
  const awaitsInclusion = line.arrival !== null && !alternative && !isAirDuctEvidence(item) && !acceptance?.enabled;
  const confidence = lineConfidence(item);
  // The failed rules are shown below with their reason; the confidence lists the others (the doubts of its reading).
  const confidenceReasons = confidence.reasons.filter(reason => !line.rule_failures.some(failure => failure.reason === reason)
    && !item.rule_results?.some(failure => failure.code === "AREA_PRINTED_BASIS_TO_DECLARE" && failure.reason === reason));
  // The list knows a line by what is left to settle; once accepted, that is what it is here.
  const state = item.is_verified && !isDoubted ? { word: "Acceptée", sign: "validated" as const } : targetedLineState(line);
  const fieldLabel = equipped ? "Surface réellement équipée" : toEnter ? "Quantité à saisir" : "Quantité";
  const category = line.arrival ? TARGETED_REVIEW_CATEGORY_LABELS[line.arrival.category] : null;
  // While typing, « Enregistrer » shows its own key.
  const hint = equipped ? "Saisissez la surface équipée et le document ou le calcul qui la justifie."
    : toEnter ? "Quantité absente du plan : saisissez-la ou confirmez-la (Entrée), puis justifiez-la."
      : item.rules_stale ? "Règles à recalculer : appuyez sur Entrée, même sans changement."
        : draft !== null ? "Échap annule." : null;
  const facts: DefinitionItem[] = [
    // Most reasons, under « Raisons », open with their category: said once.
    ...(category && !line.arrival?.reason.startsWith(category) ? [{ term: "Catégorie", value: category, mono: false }] : []),
    ...(item.source_file_name ? [{ term: "Plan", value: <OneLine>{item.source_file_name}</OneLine> }] : []),
    ...(item.source_page !== null ? [{ term: "Page", value: String(item.source_page) }] : []),
  ];
  return (
    <>
      <div className={styles.decisionBody}>
        <header className="flex flex-col gap-2">
          <h3 className="m-0 text-sm font-semibold text-foreground">{item.designation}</h3>
          <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-foreground-secondary">
            <span className="inline-flex items-center gap-1"><StateSign kind={state.sign} />{state.word}</span>
            <span aria-hidden="true">-</span>
            {isDoubted ? <><span>Contrôle du dessin</span><span aria-hidden="true">-</span></> : null}
            <span>Confiance {CONFIDENCE_WORDS[confidence.level]}</span>
          </p>
          {confidenceReasons.length > 0 ? (
            <ul aria-label="Raisons du niveau de confiance" className="m-0 list-disc space-y-1 pl-4 text-sm text-foreground-secondary">
              {confidenceReasons.map((reason) => <li key={reason}>{reason}</li>)}
            </ul>
          ) : null}
        </header>

        {/* The field shows the line's quantity: no figure above repeats it. */}
        <div className="flex flex-col gap-1">
          <label htmlFor={`targeted-quantity-${item.id}`} className="text-xs font-medium text-foreground-secondary">{fieldLabel}</label>
          <div className="flex flex-wrap items-center gap-2">
            <Input id={`targeted-quantity-${item.id}`} ref={quantityRef} size="sm" inputMode="decimal" className="w-32 font-mono tabular-nums"
              value={draft ?? quantity} placeholder="À saisir" readOnly={draft === null || disabled}
              aria-describedby={hint ? `targeted-quantity-hint-${item.id}` : undefined}
              onFocus={() => { if (draft === null && !disabled) onStartEntry(); }}
              onChange={(event) => onDraft(event.target.value)}
              onBlur={(event) => onLeaveEntry(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Enter") { event.preventDefault(); onCommit(); }
                if (event.key === "Escape") { event.preventDefault(); onCancelEntry(); }
              }} />
            <TargetedReviewUnit designation={item.designation} unit={item.unit} busy={busy} error={error} save={onSaveUnit}
              disabled={disabled || (draft !== null && draft !== quantity)} />
            {/* Pressing it keeps the focus in the field: its blur would end an unchanged entry before the click (Codex #162).
                Escape on it does nothing, as the entry's field alone cancels: the frame would fold the panel over the draft. */}
            {draft !== null ? (
              <Button size="xs" variant="outline" onMouseDown={(event) => event.preventDefault()} onClick={onCommit} disabled={disabled}
                aria-keyshortcuts="Enter" onKeyDown={(event) => { if (event.key === "Escape") event.preventDefault(); }}>
                Enregistrer<Key>Entrée</Key>
              </Button>
            ) : null}
          </div>
          {item.quantity_entry_category ? (
            <p className="m-0 text-xs text-muted-foreground">Saisie : {quantityEntryLabel(item.quantity_entry_category, item.quantity_entry_note)}</p>
          ) : null}
          {hint ? <p id={`targeted-quantity-hint-${item.id}`} className="m-0 text-xs text-muted-foreground">{hint}</p> : null}
        </div>

        <DefinitionList items={facts} />
        {showSourceEvidence && proof ? (
          <div className={workspaceContent.section}>
            <h4 className={workspaceContent.sectionTitle}>Preuve</h4>
            <p className="m-0 text-sm text-foreground-secondary">{proof}</p>
          </div>
        ) : null}

        {/* A doubt alone is said by the confidence at the top. */}
        {detailScaleWarnings?.length || line.arrival || hypothesis || alternative || otherReasons.length || line.rule_failures.length ? (
        <section aria-label="Raisons" className={workspaceContent.section}>
          <h4 className={workspaceContent.sectionTitle}>Raisons</h4>
          {detailScaleWarnings?.length ? (
            <div className="flex flex-col gap-1 text-sm">
              <p className="m-0 inline-flex items-center gap-1 font-medium"><StateSign kind="proposed" />Échelle du plan de détail</p>
              <ul className="m-0 list-none space-y-1 p-0 break-words text-foreground-secondary">
                {detailScaleWarnings.map(({ file_name, page, reason }) => (
                  <li key={JSON.stringify([file_name, page, reason])}>
                    {file_name} (p. {page}) - {reason === "no_scale" ? "Échelle manquante" : "Échelle ambiguë (plusieurs échelles lues)"}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {line.arrival || hypothesis || alternative ? (
            <p className="m-0 text-sm text-foreground-secondary">{line.arrival?.reason ?? (item.exclusion_reason ? exclusionReasonText(item.exclusion_reason) : null)}</p>
          ) : null}
          {otherReasons.map((reason) => (
            <p key={reason} className="m-0 text-sm text-foreground-secondary">{APPLY_GUARD_REASON_LABELS[reason]}</p>
          ))}
          {line.rule_failures.length > 0 ? (
            <ul className={styles.failures}>
              {line.rule_failures.map((failure) => (
                <li key={failure.rule}>
                  <p className="m-0 flex flex-wrap items-center gap-2 text-sm">
                    <StateSign kind={failure.acceptable ? "proposed" : "blocking"} />
                    <span className="font-medium text-foreground" title={fromMeasure ? undefined : failure.code}>{TAKEOFF_RULE_LABELS[failure.rule]}</span>
                  </p>
                  <p className="m-0 text-sm text-foreground-secondary">{failure.reason}</p>
                  <p className="m-0 text-xs text-muted-foreground">{alternative ? "Lecture non retenue au devis." : failure.acceptable
                    ? acceptanceReasonRule(failure) ? "Accepter (V) exige un motif." : "Accepter (V) lève cet échec."
                    : failure.code === "DN_NETWORK_MATERIAL_BLOCKED" ? "Bloqué : seul un administrateur peut forcer."
                      : failure.code === "SCALE_DIMENSION_SCOPE_UNLOCATED" ? "Surface à situer sur le plan pour retenir la quantité."
                        : "À saisir : accepter (V) ne lève pas cet échec."}</p>
                </li>
              ))}
            </ul>
          ) : null}
        </section>) : null}

        {guidance && guidance.kind !== "resolved" ? (
          <DuplicateGuidance guidance={guidance} unit={item.unit} alternative={alternative} disabled={disabled} jobId={jobId}
            onReduce={onReduce} onExclude={onExclude} onSelectPartner={onSelectPartner} partnerListed={partnerListed} partnerHref={partnerHref} />
        ) : null}

        {coverage ? (
          <section aria-label="Couverture des plans agrandis" className={workspaceContent.section}>
            <h4 className={workspaceContent.sectionTitle}>Couverture des plans agrandis</h4>
            {coverage.stale ? (
              <p role="status" className="m-0 text-sm text-warning">Règles à recalculer : rien n&apos;est proposé avant le nouveau calcul.</p>
            ) : null}
            <p className="m-0 text-sm text-foreground-secondary">
              Longueur encore comptée que le plan agrandi ne dessine pas :{" "}
              <span className="typo-data font-semibold text-foreground">{metres(coverage.uncovered_m)}</span>
            </p>
            <p className="m-0 text-sm text-foreground-secondary">
              Ligne du plan d&apos;ensemble : à indice cohérent, le plan agrandi fait foi dans son périmètre. Retirez cette longueur si
              le tronçon n&apos;existe pas ; sinon acceptez la ligne (V).
              {coverage.whole ? " Rien ne resterait de cette ligne : excluez-la si le tronçon n'existe pas." : ""}
            </p>
            {coverage.reduce_to !== null && coverage.reduction_target ? (
              <Button size="sm" variant="outline" className="w-fit" disabled={disabled} onClick={() => onReduce(coverage.reduce_to!, coverage.reduction_target!)}>
                Retirer {metres(coverage.uncovered_m)} (→ {quantityText(coverage.reduce_to)} {item.unit})
              </Button>
            ) : null}
          </section>
        ) : null}

        {!fromMeasure && <Disclosure label="Données techniques" className={styles.rules} contentClassName="pt-2">
          <pre className="typo-data max-h-64 overflow-auto rounded-control border border-border-subtle bg-surface-subtle p-2 leading-snug">
            {JSON.stringify({ rule_results: item.rule_results ?? [], rules_stale: item.rules_stale ?? false, rules_evaluated_at: item.rules_evaluated_at ?? null }, null, 2)}
          </pre>
        </Disclosure>}
      </div>

      {/* Pinned at the panel's foot under what scrolls: the decision stays in view of what it decides. */}
      <div className={styles.decisionFoot}>
        {error ? <p role="alert" className="m-0 text-sm text-danger">{error}</p> : null}
        {readOnly ? <p className="m-0 text-xs text-muted-foreground">Ce métré est accessible en lecture seule.</p> : null}
        <div role="toolbar" aria-label="Décisions" className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={disabled} onClick={onExclude} aria-keyshortcuts="E"
            title="Exclure - touche E dans la liste">Exclure<Key>E</Key></Button>
          <Button size="sm" variant="outline" disabled={disabled} onClick={onStartEntry} aria-keyshortcuts="Q F2"
            title={`${toEnter ? "Saisir" : "Corriger"} - touche Q dans la liste`}>{toEnter ? "Saisir" : "Corriger"}<Key>Q</Key></Button>
          {(line.arrival || hypothesis || alternative) && !toEnter ? (
            <Button size="sm" variant="outline" disabled={disabled} onClick={onInclude} aria-keyshortcuts="I"
              title="Inclure - touche I dans la liste">Inclure<Key>I</Key></Button>
          ) : null}
          {awaitsInclusion ? null : (
            <Button size="sm" variant="outline" className="grow" disabled={disabled || !acceptance?.enabled} onClick={onAccept} aria-keyshortcuts="V"
              title="Accepter - touche V dans la liste">Accepter<Key>V</Key></Button>
          )}
        </div>
        {!awaitsInclusion && acceptance && !acceptance.enabled && acceptance.reason && level !== null ? (
          <p className="m-0 text-xs text-muted-foreground">{acceptance.reason}</p>
        ) : null}
      </div>
    </>
  );
}

/** The Z1/Z2 duplicate: the length counted twice, the other zones' lines and the withdrawal the rule proposes. */
function DuplicateGuidance({ guidance, unit, alternative, disabled, jobId, onReduce, onExclude, onSelectPartner, partnerListed, partnerHref }: Readonly<{
  guidance: ZoneOverlapGuidance; unit: string; alternative: boolean; disabled: boolean; jobId: string;
  onReduce: TargetedReviewDecisionProps["onReduce"]; onExclude: () => void; onSelectPartner: (itemId: string) => void;
  partnerListed: (itemId: string) => boolean; partnerHref: (jobId: string, itemId: string) => string;
}>) {
  return (
    <section aria-label="Doublon entre zones" className={workspaceContent.section}>
      <h4 className={workspaceContent.sectionTitle}>Doublon entre zones</h4>
      {guidance.stale ? (
        <p role="status" className="m-0 text-sm text-warning">
          Règles à recalculer : ce doublon est peut-être déjà réglé.
        </p>
      ) : null}
      {guidance.kind === "unregistered" ? (
        <p className="m-0 text-sm text-foreground-secondary">Plans non superposables : tronçon commun non mesuré. Vérifiez, puis acceptez (V) ou excluez.</p>
      ) : (
        <p className="m-0 text-sm text-foreground-secondary">
          {guidance.kind === "candidate" ? "Longueur commune à comparer" : guidance.kind !== "pair" ? "Longueur dessinée par les autres lignes"
            : guidance.reduction_uncertain || guidance.partners.some((partner) => partner.differs) ? "Longueur dessinée au même endroit" : "Longueur comptée deux fois"} :{" "}
          <span className="typo-data font-semibold text-foreground">{metres(guidance.overlap_m ?? 0)}</span>
        </p>
      )}
      {guidance.kind !== "unregistered" && guidance.partners.some((partner) => partner.differs) ? (
        <p className="m-0 text-sm text-foreground-secondary">
          Une autre page lit ce tronçon autrement : erreur de lecture, ou deux tuyaux distincts.{" "}
          {alternative ? "Comparez les tracés avant de retenir cette lecture."
            : "Corrigez ou excluez la ligne mal lue ; si ce sont deux tuyaux, acceptez (V) une fois vérifié."}
        </p>
      ) : null}
      {guidance.kind !== "unregistered" && guidance.kind !== "candidate" && !guidance.reduction_uncertain && guidance.partners.some((partner) => partner.plan === "enlarged") ? (
        <p className="m-0 text-sm text-foreground-secondary">
          Le plan agrandi fait foi : retirez ici la longueur commune.
        </p>
      ) : null}
      {guidance.kind !== "unregistered" && guidance.kind !== "candidate" && guidance.partners.some((partner) => partner.plan === "overview") ? (
        <p className="m-0 text-sm text-foreground-secondary">
          Cette ligne du plan agrandi fait foi : corrigez celle du plan d&apos;ensemble.
        </p>
      ) : null}
      {guidance.kind === "candidate" ? <p className="m-0 text-sm text-foreground-secondary">Lecture non retenue : comparez les plans avant d&apos;inclure cette ligne dans le devis.</p> : null}
      {guidance.partners.length > 0 ? (
        <ul aria-label="Lignes des autres zones" className={styles.partners}>
          {guidance.partners.map((partner) => (
            <li key={partner.item_id} className={styles.partner}>
              <span className="flex min-w-0 flex-wrap items-center gap-1">
                <Badge size="sm" variant="outline">{partner.zone ?? "Autre page"}</Badge>
                <span className="min-w-0 break-words">{partner.designation}</span>
                {partner.plan ? <Badge size="sm" variant="outline">{partner.plan === "enlarged" ? "Plan agrandi" : "Plan d'ensemble"}</Badge> : null}
                {partner.differs ? (
                  <Badge size="sm" variant="warning">
                    Lu autrement : {partner.differs.map((difference) => ZONE_OVERLAP_DIFFERENCE_LABELS[difference]).join(", ")}
                  </Badge>
                ) : null}
              </span>
              <span className="typo-data shrink-0">{metres(partner.overlap_m)}</span>
              {partner.job_id === jobId ? (
                partnerListed(partner.item_id)
                  ? <Button size="xs" variant="link" aria-label={`Voir la ligne ${partner.designation}`}
                    onClick={() => onSelectPartner(partner.item_id)}>Voir</Button>
                  : <span className="shrink-0 text-xs text-muted-foreground">Hors de cette liste</span>
              ) : (
                <Link href={partnerHref(partner.job_id, partner.item_id)} className="shrink-0 text-xs text-primary underline-offset-4 hover:underline">
                  Ouvrir {partner.zone ?? "l'autre zone"}
                </Link>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {guidance.reduction_uncertain ? (
        <p className="m-0 text-sm text-foreground-secondary">Vérifiez les lignes concernées : cette longueur est peut-être déjà retirée.</p>
      ) : guidance.kind === "group" ? (
        <p className="m-0 text-sm text-foreground-secondary">
          Groupe de {guidance.group_size} lignes : décidez ligne par ligne.
          {guidance.remove_line
            ? " Celle-ci est entièrement dessinée sur d'autres zones : retirez-la du métré."
            : ` ${metres(guidance.own_m ?? 0)} de celle-ci ne sont dessinés sur aucune autre zone : ne l'excluez pas, acceptez-la (V) une fois vérifiée.`}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {guidance.reduce_to !== null && guidance.reduction_target ? (
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => onReduce(guidance.reduce_to!, guidance.reduction_target!)}>
            Retirer {metres(guidance.overlap_m ?? 0)} (→ {quantityText(guidance.reduce_to)} {unit})
          </Button>
        ) : null}
        {guidance.remove_line ? (
          <Button size="sm" variant="outline" disabled={disabled} onClick={onExclude} aria-keyshortcuts="E">Retirer la ligne<Key>E</Key></Button>
        ) : null}
      </div>
    </section>
  );
}
