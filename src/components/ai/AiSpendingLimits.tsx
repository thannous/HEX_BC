"use client";

import { useId, useState } from "react";
import { aiAccessApi, aiAccessErrorMessage } from "@/components/ai/ai-access-api";
import { PageSection } from "@/components/layout/page-section";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { InfoPopover } from "@/components/ui/info-popover";
import { Input } from "@/components/ui/input";
import type { ApiKeyAccessState } from "@/lib/ai/access/contracts";
import { formatUsdCeiling } from "@/lib/ai/access/openai-pricing";
import {
  AI_EXCHANGE_RATE, DEFAULT_AI_CEILINGS, NANO_USD_PER_CENT, parseCeilingCents, usdCentsForEuros,
  type AiCeilingKind, type AiCeilings,
} from "@/lib/ai/request-ceilings";

const labels: Record<AiCeilingKind, string> = {
  shortQuestion: "Question courte",
  generationOrDocument: "Génération ou document",
  assistantMessage: "Message de l'assistant",
  documentBatch: "Lot de pièces",
  takeoff: "Métré",
  lab: "Essai du laboratoire",
};
const kinds = Object.keys(labels) as AiCeilingKind[];
const valuesOf = (ceilings: AiCeilings) => Object.fromEntries(kinds.map(kind =>
  [kind, (ceilings[kind] / 100).toFixed(2).replace(".", ",")])) as Record<AiCeilingKind, string>;

export function AiSpendingLimits({ besideClaude = false, state, onSaved }: {
  /** The page also has a Claude key, which these limits do not bind. */ besideClaude?: boolean;
  state: ApiKeyAccessState; onSaved(state: ApiKeyAccessState): void;
}) {
  const id = useId();
  const saved = state.ceilings ?? DEFAULT_AI_CEILINGS;
  const offerId = state.status === "saved" ? state.connection.offerId : state.status === "empty" ? state.offerId : undefined;
  const [draft, setDraft] = useState<{ fields: Record<AiCeilingKind, string>; offerId: string } | null>(null);
  const fields = draft?.fields ?? valuesOf(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const valid = kinds.every(kind => parseCeilingCents(fields[kind]) !== null);
  const dirty = kinds.some(kind => parseCeilingCents(fields[kind]) !== saved[kind]);
  function change(values: typeof fields) {
    if (!offerId) return;
    setDraft({ fields: values, offerId: draft?.offerId ?? offerId });
    setError(null);
    setConfirmed(false);
  }
  async function save() {
    if (!draft || !dirty || !valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const limits = Object.fromEntries(kinds.map(kind => [kind, parseCeilingCents(fields[kind])])) as AiCeilings;
      const next = await aiAccessApi.saveCeilings(limits, draft.offerId);
      onSaved(next);
      setDraft(null);
      setConfirmed(true);
    } catch (cause) {
      setError(aiAccessErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return <PageSection variant="plain" headingLevel={3} title={besideClaude ? "Plafonds de ma clé API OpenAI" : "Plafonds de ma clé API"}
    description="Plafond par demande. Un lot partage le sien entre ses pièces ; les traitements en cours gardent le leur.">
    <div className="@container">
    <div className="grid grid-cols-2 gap-x-6 gap-y-4 @md:grid-cols-3">
      {kinds.map(kind => {
        const cents = parseCeilingCents(fields[kind]);
        const fieldId = `${id}-${kind}`;
        // The conversion is said while an amount changes; its rate stays in the help.
        const note = cents === null ? "Saisissez un montant positif en euros avec deux décimales au maximum."
          : cents !== saved[kind] ? "Soit " + formatUsdCeiling(usdCentsForEuros(cents) * NANO_USD_PER_CENT) : null;
        return <div key={kind} className="min-w-0 space-y-2">
          <FieldLabel htmlFor={fieldId}>{labels[kind]}</FieldLabel>
          <div className="flex items-center gap-2">
            <Input id={fieldId} inputMode="decimal" disabled={busy || !offerId} className="w-full tabular-nums"
              aria-invalid={cents === null} aria-describedby={note ? fieldId + "-conversion" : undefined}
              value={fields[kind]} onChange={event => change({ ...fields, [kind]: event.currentTarget.value })} />
            <span aria-hidden="true">€</span>
          </div>
          {note && <p id={fieldId + "-conversion"} className="text-xs text-muted-foreground tabular-nums">{note}</p>}
        </div>;
      })}
    </div>
    </div>
    <div className="mt-2 flex items-center gap-1 text-sm text-muted-foreground">
      <p>Pour le métré, la limite de l&apos;entreprise reste applicable.</p>
      <InfoPopover label="À propos de la conversion" title="Conversion en dollars">
        <p>
          OpenAI facture en dollars US. Taux fixe de la BCE du {AI_EXCHANGE_RATE.date}, 1 € = {(AI_EXCHANGE_RATE.usdPerTenThousandEur / 10_000).toFixed(4).replace(".", ",")} $ US.
          Le plafond est arrondi au centime inférieur. Le taux de votre banque peut différer.
        </p>
      </InfoPopover>
    </div>
    <div className="mt-4 flex flex-wrap items-center gap-4">
      <Button type="button" variant="outline" disabled={!valid || !dirty || busy} loading={busy} onClick={() => void save()}>Enregistrer les plafonds</Button>
      {kinds.some(kind => parseCeilingCents(fields[kind]) !== DEFAULT_AI_CEILINGS[kind]) &&
        <Button type="button" variant="ghost" disabled={busy || !offerId} onClick={() => change(valuesOf(DEFAULT_AI_CEILINGS))}>Rétablir 5 € partout</Button>}
      {dirty && <Button type="button" variant="ghost" disabled={busy} onClick={() => { setDraft(null); setError(null); }}>Annuler</Button>}
      {confirmed && <span role="status" className="text-sm">Plafonds enregistrés.</span>}
      {error && <span role="alert" className="text-sm text-danger">{error}</span>}
    </div>
  </PageSection>;
}
