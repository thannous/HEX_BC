"use client";

import { useId, useRef, useState } from "react";

import { prepareDossierItemListAction } from "@/app/dashboard/affaires/_actions/takeoff-dossier-item-list";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { DOSSIER_ITEM_STAGES, type DossierItemProposal, type DossierItemProposalRequest } from "@/lib/takeoff/dossier-item-proposal";
import { useRefreshItemList } from "./TakeoffItemListActions";

export function DossierItemProposalForm({ projectId, planSets, initialPlanSetId, revision, offerFallback }: {
  projectId: string;
  planSets: { id: string; name: string }[];
  initialPlanSetId?: string;
  revision: number;
  offerFallback: boolean;
}) {
  const labelId = useId();
  const refresh = useRefreshItemList(projectId);
  const [planSetId, setPlanSetId] = useState(initialPlanSetId ?? planSets[0]?.id ?? "");
  const [preview, setPreview] = useState<{ proposal: DossierItemProposal; signature: string } | null>(null);
  const [retained, setRetained] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<"generate" | "accept" | "template" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const outstanding = useRef<{ gesture: string; key: string } | null>(null);
  const busy = useRef(false);

  async function submit(request: DossierItemProposalRequest) {
    if (busy.current) return;
    busy.current = true;
    setStatus(request.kind);
    setError(null);
    setSaved(null);
    try {
      const result = unwrapTakeoffActionResult(await prepareDossierItemListAction(projectId, request));
      if (result.kind === "proposal") {
        setPreview({ proposal: result.proposal, signature: result.signature });
        setRetained(new Set(result.proposal.items.map(({ key }) => key)));
      } else {
        outstanding.current = null;
        setPreview(null);
        setSaved(request.kind === "template" ? "Gabarit de repli enregistré." : "Liste validée pour le métré.");
        await refresh();
      }
    } catch (failure) {
      if (failure instanceof TakeoffActionError && failure.status < 500) outstanding.current = null;
      setError(failure instanceof TakeoffActionError ? failure.message : "La réponse du serveur n’est pas arrivée. Vous pouvez réessayer.");
    } finally {
      busy.current = false;
      setStatus(null);
    }
  }

  function intentKey(gesture: string) {
    if (outstanding.current?.gesture === gesture) return outstanding.current.key;
    const key = crypto.randomUUID();
    outstanding.current = { gesture, key };
    return key;
  }

  return (
    <section aria-label="Préparer la liste des postes" className="space-y-3 rounded-md border p-3">
      {planSets.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor={labelId} className="block text-sm font-medium">Jeu de plans pour la proposition</label>
            <NativeSelect id={labelId} value={planSetId} disabled={Boolean(status)} onChange={(event) => {
              setPlanSetId(event.target.value);
              setPreview(null);
              setError(null);
              setSaved(null);
            }}>
              {planSets.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </NativeSelect>
          </div>
          <Button type="button" variant={preview ? "outline" : "primary"} disabled={Boolean(status) || !planSetId} onClick={() => {
            setPreview(null);
            void submit({ kind: "generate", planSetId });
          }}>
            Proposer les postes depuis les plans
          </Button>
        </div>
      )}
      {status === "generate" && <p role="status" className="text-sm">Lecture des plans avec votre forfait ChatGPT…</p>}
      {error && <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert>}
      {saved && <p role="status" className="text-sm">{saved}</p>}
      {preview && (
        <div className="space-y-3">
          <h3 className="font-medium">Proposition de métré · {preview.proposal.items.length} postes</h3>
          <p className="text-sm">
            Vérifiez les ouvrages et leurs repères. Décochez les postes à écarter, puis validez la liste pour la mesure détaillée.
            {revision > 0 && " Cette validation remplacera les postes issus de la source précédente et conservera les ajouts manuels."}
          </p>
          {preview.proposal.cctp.length > 0 && <p className="text-sm">CCTP consultés · {preview.proposal.cctp.join(", ")}</p>}
          {preview.proposal.omittedCctp.length > 0 && <p className="text-sm">CCTP non lus · {preview.proposal.omittedCctp.join(", ")}</p>}
          {Object.entries(DOSSIER_ITEM_STAGES).map(([stage, title]) => {
            const items = preview.proposal.items.filter((item) => item.stage === stage);
            return items.length > 0 && (
              <fieldset key={stage} className="space-y-2 border-t pt-2" disabled={Boolean(status)}>
                <legend className="pr-2 text-sm font-medium">{title}</legend>
                {items.map((item) => (
                  <label key={item.key} className="flex items-start gap-2 text-sm">
                    <input type="checkbox" checked={retained.has(item.key)} onChange={(event) => {
                      const checked = event.target.checked;
                      setRetained((current) => {
                        const next = new Set(current);
                        if (checked) next.add(item.key); else next.delete(item.key);
                        return next;
                      });
                    }} />
                    <span>
                      <span className="font-medium">{item.label} · {item.unit ?? "Unité à préciser"}</span>
                      {[item.network, item.material, item.diameter, item.scope].filter(Boolean).map((value, i) =>
                        <span key={i}> · {value}</span>)}
                      {item.evidence.map(({ name, page, indication, documentId }) => (
                        <span key={JSON.stringify([documentId, page, indication])} className="block text-muted-foreground">
                          {name} · page {page} · {indication}
                        </span>
                      ))}
                    </span>
                  </label>
                ))}
              </fieldset>
            );
          })}
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={Boolean(status) || retained.size === 0} onClick={() => {
              const keys = [...retained].sort();
              void submit({ kind: "accept", ...preview, retained: keys,
                intentKey: intentKey(JSON.stringify([preview.signature, keys])) });
            }}>{status === "accept" ? "Validation…" : "Valider les postes retenus"}</Button>
            <Button type="button" variant="outline" disabled={Boolean(status)} onClick={() => {
              setPreview(null);
              setError(null);
            }}>Écarter la proposition</Button>
          </div>
        </div>
      )}
      {offerFallback && !preview && (
        <Button type="button" variant="outline" disabled={Boolean(status)} onClick={() => {
          void submit({ kind: "template", expectedRevision: revision, intentKey: intentKey(`template:${revision}`) });
        }}>{status === "template" ? "Enregistrement…" : revision > 0 ? "Remplacer par le gabarit de repli" : "Utiliser le gabarit de repli"}</Button>
      )}
    </section>
  );
}
