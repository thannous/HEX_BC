"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { LoadingState } from "@/components/layout/loading-state";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import type { PriceProposalDialogProps } from "@/hooks/estimate-editor-view-props";
import { downloadBlob } from "@/lib/browser-download";
import { formatEUR } from "@/lib/money";
import { previewEstimatePriceProposals } from "@/lib/estimates/price-proposal-client";
import {
  consultationCsv, consultationTsv, groupConsultationArticles,
} from "@/lib/estimates/price-proposal-consultation";
import type {
  PriceProposalPreview, PriceProposalPreviewLine, PriceProposalView,
} from "@/lib/estimates/price-proposal-contracts";
import type { PriceProposalConfidence, PriceProposalScope } from "@/lib/estimates/price-proposal-plan";
import { plural } from "@/lib/text/plural";

// « Proposer les prix » (TI-808, docs/metier/reprise-des-prix.md#proposer-les-prix-dun-brouillon) : chaque ligne sans
// prix reçoit le meilleur prix trouvé ; le chiffreur coche ce qu'il retient, rien n'est écrit avant « Appliquer ».

type RowState = { proposalId: string | null; checked: boolean };
type Group = PriceProposalConfidence | "none";

const GROUPS: Array<{ key: Group; title: string; help: string }> = [
  { key: "high", title: "Confiance élevée", help: "Même article (mots, cotes et unité) à un prix récent : cochées d’office." },
  { key: "medium", title: "Confiance moyenne", help: "Désignation proche sans cote contraire, ou prix ancien : à vérifier." },
  { key: "low", title: "Confiance faible", help: "Désignation seulement voisine : à vérifier ligne par ligne." },
  { key: "none", title: "Aucun prix comparable", help: "Rien dans le catalogue ni dans les devis émis, dans l’unité de la ligne." },
];
const CONFIDENCE_LABEL: Record<PriceProposalConfidence, string> = { high: "Élevée", medium: "Moyenne", low: "Faible" };
const CONFIDENCE_VARIANT: Record<PriceProposalConfidence, "success" | "warning" | "neutral"> = {
  high: "success", medium: "warning", low: "neutral",
};
const SCOPE_LABEL: Record<PriceProposalScope, string> = {
  supply_only: "Fourniture seule", supply_and_labor: "Fourni posé", labor_only: "Pose seule", unknown: "Contenu non précisé",
};
const STATUS_LABEL: Record<string, string> = { sent: "envoyé", accepted: "accepté" };
const hours = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 4 });
const quantityFormat = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });
const frenchDate = (value: string | null) => {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? new Date(time).toLocaleDateString("fr-FR") : null;
};

/** Source of a price in the words of the estimator: offer, catalogue article or issued estimate, with its date. */
function sourceText(proposal: PriceProposalView) {
  const date = frenchDate(proposal.price_date);
  if (proposal.source === "previous_estimate" && proposal.origin_estimate) {
    const origin = proposal.origin_estimate;
    return `Devis ${STATUS_LABEL[origin.status] ?? origin.status} « ${origin.project_name} » v${origin.version_number}` +
      `${date ? ` du ${date}` : ""} — ligne « ${proposal.designation} »` +
      `${origin.sold_pu_ht_cents !== null ? `, vendue ${formatEUR(origin.sold_pu_ht_cents)} HT/u` : ""}`;
  }
  const article = `article « ${proposal.designation} »${proposal.product_reference ? ` (réf. ${proposal.product_reference})` : ""}`;
  if (proposal.source === "supplier_offer") {
    return `Offre ${proposal.supplier_name ?? "fournisseur"}${proposal.supplier_reference ? ` réf. ${proposal.supplier_reference}` : ""}` +
      `${date ? ` du ${date}` : ""} — ${article}`;
  }
  return `Prix de référence du catalogue${date ? ` du ${date}` : ""} — ${article}`;
}

function optionLabel(proposal: PriceProposalView) {
  const source = proposal.source === "previous_estimate" ? `Devis « ${proposal.origin_estimate?.project_name ?? ""} »`
    : proposal.source === "supplier_offer" ? `Offre ${proposal.supplier_name ?? ""}` : "Prix catalogue";
  return `${formatEUR(proposal.pu_ht_cents)} HT/u · ${source} · ${SCOPE_LABEL[proposal.scope]} · confiance ${CONFIDENCE_LABEL[proposal.confidence].toLowerCase()}`;
}

function groupOf(line: PriceProposalPreviewLine): Group {
  return line.proposals[0]?.confidence ?? "none";
}

function initialRows(preview: PriceProposalPreview): Record<string, RowState> {
  return Object.fromEntries(preview.lines.map((line) => {
    const best = line.proposals[0];
    return [line.line_id, { proposalId: best?.proposal_id ?? null, checked: best?.confidence === "high" }];
  }));
}

function chosenProposal(line: PriceProposalPreviewLine, row: RowState | undefined) {
  return row?.proposalId ? line.proposals.find((proposal) => proposal.proposal_id === row.proposalId) : undefined;
}

export function PriceProposalDialog({ isOpen, targetVersionId, onClose, prepareSearch, onConfirm }: PriceProposalDialogProps) {
  const [preview, setPreview] = useState<PriceProposalPreview | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const isBusy = isSearching || isSubmitting;

  const search = useCallback(async () => {
    setIsSearching(true);
    setSearchError(null);
    setSubmitError(null);
    setCopyStatus(null);
    try {
      // The search reads the saved draft: pending edits are saved first, so it reads what the estimator sees.
      if (!(await prepareSearch())) {
        setPreview(null);
        setSearchError("Les modifications en cours doivent être enregistrées avant la recherche. Réessayez.");
        return;
      }
      const result = await previewEstimatePriceProposals(targetVersionId);
      setPreview(result);
      setRows(initialRows(result));
    } catch (error) {
      setPreview(null);
      setSearchError(error instanceof Error ? error.message : "Impossible de rechercher les prix.");
    } finally {
      setIsSearching(false);
    }
  }, [prepareSearch, targetVersionId]);

  useEffect(() => {
    if (!isOpen) return;
    void search();
    // One search per opening; « Relancer la recherche » runs it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, targetVersionId]);

  const grouped = useMemo(() => {
    const groups = new Map<Group, PriceProposalPreviewLine[]>(GROUPS.map((group) => [group.key, []]));
    for (const line of preview?.lines ?? []) groups.get(groupOf(line))!.push(line);
    return groups;
  }, [preview]);

  const selections = useMemo(() => (preview?.lines ?? []).flatMap((line) => {
    const row = rows[line.line_id];
    const proposal = row?.checked ? chosenProposal(line, row) : undefined;
    return proposal ? [{ line, proposal }] : [];
  }), [preview, rows]);

  const impactCents = selections.reduce((sum, { line, proposal }) => sum + proposal.line_gross_ht_cents - line.current_gross_ht_cents, 0);

  const consultation = useMemo(() => {
    const selected = new Set(selections.map(({ line }) => line.line_id));
    return groupConsultationArticles((preview?.lines ?? []).filter((line) => !selected.has(line.line_id))
      .map((line) => ({ ...line, id: line.line_id })));
  }, [preview, selections]);

  function updateRow(lineId: string, patch: Partial<RowState>) {
    setRows((current) => ({ ...current, [lineId]: { ...(current[lineId] ?? { proposalId: null, checked: false }), ...patch } }));
  }

  function checkGroup(group: Group, checked: boolean) {
    setRows((current) => {
      const next = { ...current };
      for (const line of grouped.get(group) ?? []) {
        const row = next[line.line_id];
        if (row?.proposalId) next[line.line_id] = { ...row, checked };
      }
      return next;
    });
  }

  function exportCsv() {
    downloadBlob(new Blob(["﻿", consultationCsv(consultation)], { type: "text/csv;charset=utf-8" }), "lignes-a-consulter.csv");
  }

  async function copyConsultation() {
    try {
      await navigator.clipboard.writeText(consultationTsv(consultation));
      setCopyStatus(`${plural(consultation.length, "article copié", "articles copiés")} : collez-les dans un tableur ou un courriel.`);
    } catch {
      setCopyStatus("La copie a été refusée par le navigateur. Utilisez l’export CSV.");
    }
  }

  async function apply() {
    if (!preview || selections.length === 0) return;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await onConfirm({
        target_updated_at: preview.version.updated_at, operation_key: crypto.randomUUID(),
        selections: selections.map(({ line, proposal }) => ({
          line_id: line.line_id, proposal_id: proposal.proposal_id,
          expected_supply_cost_cents: proposal.supply_cost_cents, expected_pu_ht_cents: proposal.pu_ht_cents,
        })),
      });
      onClose();
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "Impossible d’appliquer les prix.");
    } finally {
      setIsSubmitting(false);
    }
  }

  const proposedCount = (preview?.lines ?? []).filter((line) => line.proposals.length > 0).length;

  return (
    <Dialog open={isOpen} closeOnOutsidePress={false} onOpenChange={(open) => { if (!open && !isBusy) onClose(); }}>
      <DialogContent size="full" className="sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>Proposer les prix</DialogTitle>
          <DialogDescription>
            Pour chaque ligne sans prix, un prix est cherché dans le catalogue (offres fournisseurs, prix de référence des
            articles) et dans les devis émis de l’entreprise, toujours dans l’unité de la ligne. Rien n’est appliqué avant
            votre confirmation, et une ligne qui a déjà un prix n’est jamais modifiée.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="max-h-[70vh] overflow-y-auto">
          {isSearching ? <LoadingState label="Recherche des prix des lignes sans prix…" className="py-6" /> : null}
          {searchError ? <Alert variant="danger">{searchError}</Alert> : null}

          {preview && !isSearching ? (
            <div className="grid gap-4">
              {preview.searched_line_count === 0 ? (
                <Alert variant="info">Toutes les lignes chiffrables de ce devis ont déjà un prix.</Alert>
              ) : (
                <>
                  <div className="grid gap-1">
                    <p data-testid="price-proposal-summary" className="text-sm font-medium text-foreground">
                      {plural(preview.searched_line_count, "ligne sans prix", "lignes sans prix")} ·{" "}
                      {proposedCount} avec un prix proposé · {preview.searched_line_count - proposedCount} sans prix comparable
                    </p>
                    <p className="text-xs text-foreground-secondary">
                      Sources : catalogue ({plural(preview.sources.catalogue_searches, "recherche")}
                      {preview.sources.catalogue_failures > 0
                        ? `, dont ${preview.sources.catalogue_failures} indisponible${preview.sources.catalogue_failures > 1 ? "s" : ""}`
                        : ""}) ·{" "}
                      {preview.sources.previous_estimates.length > 0
                        ? `devis émis : ${preview.sources.previous_estimates
                          .map((source) => `${source.project_name} v${source.version_number}`).join(", ")}`
                        : "aucun devis émis au moteur 3 à reprendre"}
                    </p>
                  </div>

                  <section aria-labelledby="price-proposal-impact-title"
                    className="rounded-control border border-border bg-surface-subtle p-4">
                    <h3 id="price-proposal-impact-title" className="text-sm font-medium text-foreground">Impact sur le total HT</h3>
                    <p data-testid="price-proposal-impact" className="mt-1 text-sm text-foreground">
                      {plural(selections.length, "prix coché", "prix cochés")} : {impactCents >= 0 ? "+" : "−"}
                      {formatEUR(Math.abs(impactCents))} HT · total HT actuel {formatEUR(preview.version.total_ht_cents)}, soit environ{" "}
                      {formatEUR(preview.version.total_ht_cents + impactCents)} HT
                    </p>
                    <p className="mt-1 text-xs text-foreground-secondary">
                      Montant brut des lignes (quantité × PU de ce devis), avant remise et arrondi du devis, recalculés à
                      l’application.
                    </p>
                  </section>

                  {GROUPS.map((group) => {
                    const lines = grouped.get(group.key) ?? [];
                    if (lines.length === 0) return null;
                    const titleId = `price-proposal-group-${group.key}`;
                    return (
                      <section key={group.key} aria-labelledby={titleId} data-testid="price-proposal-group" data-group={group.key}
                        className="grid gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 id={titleId} className="text-sm font-medium text-foreground">{group.title} ({lines.length})</h3>
                            <p className="text-xs text-foreground-secondary">{group.help}</p>
                          </div>
                          {group.key !== "none" ? (
                            <div className="flex flex-wrap gap-2">
                              <Button type="button" variant="outline" size="md" disabled={isBusy} onClick={() => checkGroup(group.key, true)}>
                                Tout accepter
                              </Button>
                              <Button type="button" variant="ghost" size="md" disabled={isBusy} onClick={() => checkGroup(group.key, false)}>
                                Tout décocher
                              </Button>
                            </div>
                          ) : null}
                        </div>
                        <ul className="grid gap-2" aria-labelledby={titleId}>
                          {lines.map((line) => (
                            <ProposalRow key={line.line_id} line={line} row={rows[line.line_id]} disabled={isBusy}
                              onChange={(patch) => updateRow(line.line_id, patch)} />
                          ))}
                        </ul>
                      </section>
                    );
                  })}

                  <section aria-labelledby="price-proposal-consultation-title"
                    className="rounded-control border border-border bg-surface-subtle p-4">
                    <h3 id="price-proposal-consultation-title" className="text-sm font-medium text-foreground">
                      Lignes à consulter ({plural(consultation.length, "article")})
                    </h3>
                    <p className="mt-1 text-xs text-foreground-secondary">
                      Les lignes qui resteront sans prix (aucun prix comparable ou proposition non cochée), regroupées par
                      article — désignation, DN, matériau et unité — avec leur quantité cumulée, pour une consultation
                      fournisseur.
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button type="button" variant="outline" size="md" disabled={isBusy || consultation.length === 0}
                        onClick={exportCsv} data-testid="price-proposal-export-csv">
                        Exporter en CSV
                      </Button>
                      <Button type="button" variant="ghost" size="md" disabled={isBusy || consultation.length === 0}
                        onClick={() => void copyConsultation()}>
                        Copier pour une consultation
                      </Button>
                    </div>
                    {copyStatus ? <p role="status" className="mt-2 text-xs text-foreground">{copyStatus}</p> : null}
                  </section>
                </>
              )}
            </div>
          ) : null}
          {submitError ? <Alert variant="danger">{submitError}</Alert> : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={isBusy}>Annuler</Button>
          <Button type="button" variant="outline" onClick={() => void search()} disabled={isBusy}>Relancer la recherche</Button>
          <Button type="button" onClick={() => void apply()} disabled={!preview || selections.length === 0 || isBusy}
            data-testid="price-proposal-apply">
            {isSubmitting ? "Application en cours…" : `Appliquer ${plural(selections.length, "prix", "prix")}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ProposalRow({ line, row, disabled, onChange }: {
  line: PriceProposalPreviewLine;
  row: RowState | undefined;
  disabled: boolean;
  onChange: (patch: Partial<RowState>) => void;
}) {
  const proposal = chosenProposal(line, row);
  const context = [
    line.unit_code ?? "Sans unité",
    line.quantity !== null ? `Q ${quantityFormat.format(line.quantity)}` : null,
    line.section_path.length > 0 ? line.section_path.join(" › ") : null,
  ].filter(Boolean).join(" · ");
  return (
    <li data-testid="price-proposal-row" data-line-id={line.line_id} className="rounded-control border border-border p-4">
      <div className="flex items-start gap-4">
        {proposal ? (
          <input type="checkbox" className="mt-1 size-4 accent-primary" checked={row?.checked ?? false} disabled={disabled}
            aria-label={`Appliquer le prix proposé pour « ${line.title} »`} onChange={(event) => onChange({ checked: event.target.checked })} />
        ) : <span aria-hidden="true" className="mt-1 size-4 shrink-0" />}
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium text-foreground">{line.title}</p>
            {proposal ? (
              <>
                <Badge size="sm" variant={CONFIDENCE_VARIANT[proposal.confidence]}>
                  Confiance {CONFIDENCE_LABEL[proposal.confidence].toLowerCase()}
                </Badge>
                <Badge size="sm" variant="info">{SCOPE_LABEL[proposal.scope]}</Badge>
                {proposal.is_stale ? <Badge size="sm" variant="warning">Prix ancien</Badge> : null}
              </>
            ) : <Badge size="sm" variant="neutral">Aucun prix comparable</Badge>}
          </div>
          <p className="text-xs text-foreground-secondary">{context}</p>
          {line.proposals.length > 1 ? (
            <NativeSelect aria-label={`Prix proposé pour « ${line.title} »`} value={row?.proposalId ?? ""} disabled={disabled}
              onChange={(event) => onChange({ proposalId: event.target.value || null })}>
              {line.proposals.map((entry) => <option key={entry.proposal_id} value={entry.proposal_id}>{optionLabel(entry)}</option>)}
            </NativeSelect>
          ) : null}
          {proposal ? (
            <>
              <p data-testid="price-proposal-price" className="text-sm text-foreground">
                PU proposé <strong>{formatEUR(proposal.pu_ht_cents)} HT</strong>
                {line.unit_code ? ` /${line.unit_code}` : ""} · ligne {formatEUR(proposal.line_gross_ht_cents)} HT
                {proposal.supply_cost_cents !== null ? ` · coût fourniture ${formatEUR(proposal.supply_cost_cents)}` : ""}
                {proposal.hours_per_unit ? ` · ${hours.format(proposal.hours_per_unit)} h/u` : ""}
              </p>
              <p className="text-xs text-foreground-secondary">{sourceText(proposal)}</p>
              <p className="text-xs text-foreground-secondary">
                {proposal.scope === "supply_only"
                  ? "Comprend la fourniture seule : la pose n’est pas chiffrée par ce prix."
                  : proposal.scope === "supply_and_labor" ? "Comprend la fourniture et la pose (heures reprises)."
                    : proposal.scope === "labor_only" ? "Comprend la pose seule." : "Contenu du prix non précisé par sa source."}
                {proposal.transport_mode === "included" ? " Transport inclus." : proposal.transport_mode === "excluded" ? " Transport non inclus." : ""}
              </p>
              {proposal.differences.map((difference) => <p key={difference} className="text-xs text-warning">{difference}</p>)}
            </>
          ) : null}
        </div>
      </div>
    </li>
  );
}
