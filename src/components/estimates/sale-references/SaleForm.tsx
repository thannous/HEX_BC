"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { recordSaleReference } from "@/app/dashboard/_actions/sale-references";
import { statusLabels, type SaleQuery } from "@/lib/estimates/sale-references/contract";
import { MAX_CENTS, parseCurrencyToCents, type SupportedEstimateCurrency } from "@/lib/money";
import { displayUnit } from "@/lib/units/display";

export function SaleForm({ query, currency, unit, cancel, saved }: {
  query: SaleQuery; currency: SupportedEstimateCurrency; unit: string; cancel(): void; saved(): void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [company, setCompany] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const data = new FormData(event.currentTarget);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const cents = parseCurrencyToCents(currency === "EUR" ? value("pu") : value("pu").replace(",", "."), currency);
    const quantity = Number(value("quantity").replace(",", "."));
    if (!cents || cents < 0 || cents > MAX_CENTS || !/^\d+([.,]\d{1,2})?$/.test(value("pu")) ||
        !/^\d+([.,]\d{1,3})?$/.test(value("quantity")) || !(quantity > 0 && quantity < 1e9)) {
      return setError("Vérifiez le PU positif au centime et la quantité positive à trois décimales maximum.");
    }
    setSaving(true);
    const ok = await recordSaleReference({
      ...query, project: value("project"), source: value("source"), status: value("status"), visibility: value("visibility"),
      note: value("note"), confirmed: value("scope") === "same", date: value("date"), cents, quantity,
    }).catch(() => false);
    if (ok) saved();
    else {
      setSaving(false);
      setError("Enregistrement impossible. Vérifiez les champs et la version du devis.");
    }
  }
  return <form onSubmit={submit}>
    <fieldset disabled={saving} className="grid min-w-0 gap-2">
      <legend className="mb-2 text-base font-semibold">Ajouter un prix de vente</legend>
      <label>Affaire<Input name="project" required maxLength={120} /></label>
      <label>Devis et ligne source<Input name="source" required maxLength={160} placeholder="N° du devis, version, poste" /></label>
      <div className="grid grid-cols-2 gap-2">
        <label className="min-w-0">Date du prix<Input type="date" name="date" required min="1900-01-01" /></label>
        <label>État<NativeSelect name="status" defaultValue="internal">
          {Object.entries(statusLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </NativeSelect></label>
        <label className="flex flex-col justify-between">PU HT avant remise ({currency}/{displayUnit(unit)})<Input name="pu" required inputMode="decimal" /></label>
        <label className="flex flex-col justify-between">Quantité ({displayUnit(unit)})<Input name="quantity" required inputMode="decimal" /></label>
      </div>
      <label>Prestations et limites<Textarea name="note" rows={2} required maxLength={400}
        placeholder="Pose, supportage, isolation, exclusions…" /></label>
      <label>Comparaison avec cette ligne<NativeSelect name="scope" defaultValue="unknown">
        <option value="unknown">Périmètre différent ou à vérifier</option>
        <option value="same">Même unité, même pose et mêmes prestations</option>
      </NativeSelect></label>
      <label>Visibilité<NativeSelect name="visibility" defaultValue="personal" onChange={e => setCompany(e.target.value === "company")}>
        <option value="personal">Moi uniquement</option>
        <option value="company">Mon entreprise</option>
      </NativeSelect></label>
      <p className="text-xs text-muted-foreground">{company
        ? "Les chiffreurs de l’entreprise verront aussi l’affaire, la source et les limites saisies."
        : "Référence privée, sans modification du devis."}</p>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={cancel}>Annuler</Button>
        <Button type="submit">{saving ? "Enregistrement…" : "Enregistrer"}</Button>
      </div>
    </fieldset>
  </form>;
}
