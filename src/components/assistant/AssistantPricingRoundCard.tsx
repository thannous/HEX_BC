"use client";

import { formatRoundAmount, type PricingRoundController, type PricingRoundProposal } from "@/components/estimates/editor/pricing-round-controller";
import { plural } from "@/lib/text/plural";

import { AssistantCard, AssistantCardButton, AssistantCardNote, AssistantCardRows, type AssistantCardRowProps } from "./AssistantCard";
import { usePricingRoundView } from "./pricing-round-state";

const LABEL = "Tournée de chiffrage";

const day = (value: string | null) => {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" }) : null;
};

function proposalRows(proposal: PricingRoundProposal): AssistantCardRowProps[] {
  const amount = (cents: number | null) => formatRoundAmount(cents, proposal.currency);
  const change = (before: number | null, after: number | null) => `${amount(before)} → ${amount(after)}`;
  const { offer } = proposal;
  return [
    offer
      ? { label: "Offre retenue", value: offer.price,
        detail: [offer.supplier, offer.reference, day(offer.date) ? `tarif du ${day(offer.date)}` : null,
          offer.transport === "excluded" ? "hors transport" : offer.transport === "included" ? "transport inclus" : null,
          offer.stale ? "périmée" : null].filter(Boolean).join(" - ") }
      : { label: "Changement", value: proposal.change },
    { label: "Prix de revient", value: change(proposal.before.cost, proposal.after.cost),
      ...(proposal.basis === "stored" ? { detail: "avant : non recalculé" } : {}) },
    { label: "Total de la ligne", value: change(proposal.before.line, proposal.after.line),
      ...(proposal.netLineTotal ? { detail: "net de remise et d'arrondi" } : {}) },
    { label: "Total HT du devis", value: change(proposal.before.total, proposal.after.total), total: true },
  ];
}

/**
 * The pricing round of the estimate editor (TI-746), drawn by the application from the page's round, without a model
 * call: the supplier preselection first, then each line to price with its place in the round, and one proposal at a time
 * with the engine's before and after. « Appliquer » is the member's gesture, and the only one that writes: it never takes
 * the focus, and the composer's Entrée never reaches it.
 */
export function AssistantPricingRoundCard({ controller }: { controller: PricingRoundController }) {
  const view = usePricingRoundView(controller);
  if (!view) return null;
  const notice = view.notice
    ? <AssistantCardNote tone="plain" role={view.notice.tone === "refusal" ? "alert" : "status"}>{view.notice.text}</AssistantCardNote> : null;
  const next = (
    <AssistantCardButton tone="quiet" type="button" push disabled={view.busy === "applying"} onClick={() => controller.next()}>Ligne suivante →</AssistantCardButton>
  );
  const meta = view.total ? "Ligne à chiffrer" : undefined;
  const position = view.total ? `${view.position} / ${view.total}` : null;

  if (view.step === "preselection") {
    return (
      <AssistantCard label={LABEL} title={LABEL} position={plural(view.total, "ligne")}
        footer={<>
          <AssistantCardButton tone="outline" type="button" onClick={() => controller.openPreselection()}>Présélection fournisseurs</AssistantCardButton>
          {next}
        </>}>
        <p className="m-0">Commencez par la présélection fournisseurs du devis, puis passez les lignes « Prix manquant » et « Non chiffrée » une à une.</p>
      </AssistantCard>
    );
  }
  if (view.step === "done" || !view.lineId) {
    return (
      <AssistantCard label={LABEL} title={LABEL}
        footer={<AssistantCardButton tone="outline" type="button" onClick={() => controller.next()}>Relancer la tournée</AssistantCardButton>}>
        {notice ?? <p className="m-0">Plus aucune ligne à chiffrer dans cette tournée.</p>}
      </AssistantCard>
    );
  }
  const { proposal } = view;
  if (!proposal) {
    return (
      <AssistantCard label={`${LABEL} - ${view.title ?? ""}`} title={view.title ?? LABEL} meta={meta} position={position} footer={next}>
        {view.busy === "simulating" ? <AssistantCardNote role="status">Simulation du moteur…</AssistantCardNote>
          : <AssistantCardNote>{view.readOnly
            ? "Ce devis n'est pas modifiable par vous : la tournée est en lecture."
            : "Demandez une proposition : retenir une offre lue, changer le K FO, ou passer la ligne dans un statut avec son motif."}</AssistantCardNote>}
        {notice}
      </AssistantCard>
    );
  }
  // As on the board: the line's name as the title, the round in the meta line; the card is still named a proposal.
  return (
    <AssistantCard label={`Proposition - ${proposal.title}`} title={proposal.title} meta={LABEL} position={position}
      footer={<>
        <AssistantCardButton tone="ink" type="button" disabled={view.busy !== null} data-agent-confirm="Applique la proposition au devis" data-assistant-simulation={proposal.id}
          onClick={() => void controller.apply(proposal.id)}>Appliquer</AssistantCardButton>
        <AssistantCardButton tone="outline" type="button" disabled={view.busy !== null} onClick={() => controller.ignore(proposal.id)}>Ignorer</AssistantCardButton>
        {next}
      </>}
      note={view.busy === "applying" ? "Application…" : "Simulation du moteur. Rien n'est enregistré avant « Appliquer »."}>
      <AssistantCardRows rows={proposalRows(proposal)} />
      {proposal.basis === "stored" ? <AssistantCardNote>Avant : montants enregistrés du devis, son prix de revient n&apos;est pas recalculé.</AssistantCardNote> : null}
      {notice}
    </AssistantCard>
  );
}
