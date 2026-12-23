"use client";

import { useState } from "react";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { saveAssemblyReviews, type EstimateAssemblyLaborRole, type EstimateAssemblySummary } from "@/lib/estimates/assemblies-client";
import { assemblyControls, awaitingReview, commonAssemblyChecks, reviewLabels } from "@/lib/estimates/assembly-review";
import { readDimensionFamily } from "@/lib/estimates/assembly-dimension-variants";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { formatEUR } from "@/lib/money";
import { plural } from "@/lib/text/plural";
import { KitContents } from "./AssemblyKitContents";

function dimensionOf(row: EstimateAssemblySummary) {
  return readDimensionFamily(row.sourceMetadata)?.dimension ??
    row.name.match(/(?:Ø|DN)\s*\d+(?:[,.]\d+)?(?:\s*mm)?/i)?.[0] ?? "";
}

type Props = {
  rows: EstimateAssemblySummary[];
  laborRoles?: EstimateAssemblyLaborRole[];
  series: boolean;
  onClose: () => void;
  onSaved: (count: number, validated: boolean) => void;
};

export function AssemblyReviewDialog({ rows, series, onClose, onSaved, laborRoles = [] }: Props) {
  const single = series ? null : rows[0];
  const original = single?.review;
  const [dimension, setDimension] = useState("");
  const [selected, setSelected] = useState<string[]>(single ? [single.id] : []);
  const [checks, setChecks] = useState(() => commonAssemblyChecks(single ? [single] : []));
  const [note, setNote] = useState(original?.note ?? "");
  const [score, setScore] = useState(original?.score?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const dimensions = Array.from(new Set(rows.map(dimensionOf).filter(Boolean)));
  const visible = rows.filter(row => !dimension || dimensionOf(row) === dimension);
  const eligible = visible.filter(row => awaitingReview(row.review) && !row.review?.issues.length);
  const chosen = visible.filter(row => selected.includes(row.id));
  const canValidate = chosen.length > 0 && chosen.every(row => eligible.includes(row)) && Object.values(checks).every(Boolean);
  function select(ids: string[]) {
    setSelected(ids);
    setChecks(commonAssemblyChecks(eligible.filter(row => ids.includes(row.id))));
  }
  async function submit(validate: boolean) {
    if (busy || !chosen.length || (validate && !canValidate)) return;
    setBusy(true);
    setError(undefined);
    try {
      await saveAssemblyReviews(chosen.map(row => ({
        id: row.id, updated_at: row.updatedAt, checks,
        note: single ? note : row.review?.note, score: single ? (score ? Number(score) : null) : row.review?.score,
      })), validate);
      onSaved(chosen.length, validate);
    } catch (cause) {
      setError(userErrorMessage(cause, "Enregistrement impossible."));
      setBusy(false);
    }
  }

  return <Dialog open closeOnOutsidePress={false} onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{series ? "Valider par série" : "Fiabilité de l’ouvrage"}</DialogTitle>
        <DialogDescription>{series ? "Sélection parmi les résultats affichés. Les kits incomplets restent hors devis." :
          "Le compteur sur 3 indique vos contrôles manuels. Les alertes sont détectées automatiquement. Seule la validation autorise l’utilisation en devis."}</DialogDescription>
      </DialogHeader>
      <fieldset disabled={busy} className="min-h-0 space-y-4 overflow-y-auto pr-2 text-sm">
        {series && <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2">
            <input type="checkbox" disabled={!eligible.length} checked={!!eligible.length && eligible.length === selected.length}
              onChange={event => select(event.target.checked ? eligible.map(row => row.id) : [])} />
            Tous les kits complets ({eligible.length})
          </label>
          {!!dimensions.length && <NativeSelect aria-label="Dimension" className="w-auto" value={dimension}
            onChange={event => { setDimension(event.target.value); select([]); }}>
            <option value="">Toutes les dimensions</option>
            {dimensions.map(value => <option key={value}>{value}</option>)}
          </NativeSelect>}
        </div>}
        {visible.map(row => <section key={row.id} className="border-t border-border pt-4">
          <div className="flex flex-wrap justify-between gap-2">
            <label className="flex items-center gap-2 font-semibold">
              {series && <input type="checkbox" disabled={!eligible.includes(row)} checked={selected.includes(row.id)}
                onChange={event => select(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />}
              {row.name}
            </label>
            <span className="text-xs text-muted-foreground">{reviewLabels[row.review?.state ?? "legacy"]} · {formatEUR(row.directCostCents ?? 0)} HT{row.review?.issues.length ? " · à compléter" : ""}</span>
          </div>
          {awaitingReview(row.review) && !!row.review?.issues.length &&
            <p className="mt-1 text-xs text-warning"><strong>Alertes automatiques</strong> · {row.review.issues.join(" · ")}</p>}
          {!!row.review?.parents.length && <p className="text-xs">Utilisé dans {row.review.parents.join(", ")}</p>}
          <KitContents id={row.id} expanded={!series} laborRoles={laborRoles} />
        </section>)}
        <div className="space-y-2 rounded-control bg-muted p-4">
          <strong>{series ? "Pour chaque kit sélectionné, j’ai vérifié" : "Contrôles manuels"}</strong>
          {series && <p className="text-xs text-muted-foreground">Seuls les contrôles déjà confirmés pour tous les ouvrages sélectionnés sont précochés.</p>}
          {assemblyControls.map(({ key, summary }) => <label key={key} className="flex items-center gap-2">
            <input type="checkbox" disabled={!chosen.length} checked={checks[key]}
              onChange={e => setChecks({ ...checks, [key]: e.target.checked })} />
            {summary}
          </label>)}
        </div>
        {single && <div className="grid gap-2">
          <label className="flex items-center justify-between">Avis de l’équipe · facultatif
            <NativeSelect aria-label="Note sur dix" className="w-auto" value={score} onChange={e => setScore(e.target.value)}>
              <option value="">Sans note</option>
              {Array.from({ length: 11 }, (_, i) => <option key={i} value={i}>{i}/10</option>)}
            </NativeSelect>
          </label>
          <span className="text-xs font-medium">Commentaire interne partagé avec l’équipe</span>
          <Textarea aria-label="Commentaire partagé" className="rounded-control border border-border p-2" maxLength={1000}
            placeholder="Ex. Confirmer la longueur de tige." value={note} onChange={e => setNote(e.target.value)} />
        </div>}
      </fieldset>
      {error && <Alert variant="danger">{error}</Alert>}
      <DialogFooter className="flex-wrap gap-2">
        <Button variant="ghost" disabled={busy} onClick={onClose}>Annuler</Button>
        {single && <Button variant="outline" disabled={busy} onClick={() => void submit(false)}>Enregistrer les contrôles</Button>}
        <Button disabled={busy || !canValidate} onClick={() => void submit(true)}>
          {single ? "Valider le kit" : "Valider " + plural(chosen.length, "kit")}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
