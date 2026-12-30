"use client";

import { useState } from "react";
import { DESIGN_TOKENS } from "@/lib/design-tokens";
import { PurchaseOrderDocument } from "@/components/PurchaseOrderDocument";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Field, FieldLabel } from "@/components/ui/field";
import { FilePicker } from "@/components/ui/file-picker";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { previewTemplate } from "@/lib/purchase-orders/template-display";
import { bankSchema, type CompanyBank, type OrderBank } from "@/lib/purchase-orders/templates";
import { OrderDocumentPreview } from "../_components/OrderDocumentPreview";
import { publishTemplates } from "./actions";

const fields = {
  name: "Dénomination ou nom", form: "Forme juridique", capital: "Capital social (€)",
  seat: "Siège social", siren: "SIREN", registry: "Ville du RCS", siret: "SIRET de l'établissement",
  vat: "N° de TVA", address: "Adresse de l'établissement", phone: "Téléphone",
  additional: "Mention complémentaire",
};
const colorField = "h-9 cursor-pointer rounded-control border border-border bg-surface p-1 pointer-coarse:h-11";
const layouts = { classic: "Classique", visa: "Avec signature", compact: "Tableau compact" };
type Model = OrderBank["models"][number];

async function logoData(file: File) {
  if (!["image/jpeg", "image/png"].includes(file.type) || file.size > 4000000) throw new Error();
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 780 / image.width, 360 / image.height);
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error();
    ctx.fillStyle = DESIGN_TOKENS.paper;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/jpeg", 0.9);
    if (data.length > 220000) throw new Error();
    return data;
  } finally { image.close(); }
}

function Example({ bank, model, count }: { bank: OrderBank; model: Model; count: number }) {
  const items = Array.from({ length: count }, (_, i) => ({
    key: String(i), designation: count === 1 ? "Remplacement du réseau en fonte, dépose et évacuation des canalisations existantes" : `Fourniture de chantier - article ${i + 1}`,
    unit: count === 1 ? "ens" : "u", priceUnit: count === 1 ? "ens" : "u", quantity: 1, unitPriceHtCents: 15000, lineTotalHtCents: 15000, taxRateBp: 2000,
  }));
  return (
    <OrderDocumentPreview label="Aperçu du modèle de commande">
      <PurchaseOrderDocument template={previewTemplate(bank, model.id)} reference="EXEMPLE-001" orderDate="2026-12-11"
        expectedDeliveryDate="2026-12-16" issuerName="Camille Martin" issuerRole="Responsable des achats"
        issuerEmail="camille@example.test" notes="Prévenir le contact sur site avant la livraison."
        supplier={{ name: "Fournisseur exemple", address: "2 rue des Ateliers", city: "Lyon", postal_code: "69003", email: "commandes@example.test" }}
        deliverySite={{ name: "Chantier exemple", address: "5 rue du Moulin", postal_code: "69002", city: "Lyon" }}
        items={items} totalHtCents={15000 * count} totalTaxCents={3000 * count} totalTtcCents={18000 * count} />
    </OrderDocumentPreview>
  );
}

export function TemplateLibrary({ initial, admin, showIdentity }: { initial: CompanyBank; admin: boolean; showIdentity?: boolean }) {
  const [bank, setBank] = useState(initial.bank);
  const [revision, setRevision] = useState(initial.revision);
  const [selected, select] = useState(bank.preferred);
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const model = bank.models.find(m => m.id === selected)!;

  function change(patch: Partial<OrderBank>) {
    setStatus("Modifications non enregistrées");
    setError("");
    setBank({ ...bank, ...patch });
  }
  function update(patch: Partial<Model>) {
    change({ models: bank.models.map(m => m === model ? { ...m, ...patch } : m) });
  }
  async function save() {
    const checked = bankSchema.safeParse(bank);
    if (!checked.success) {
      setError("Renseignez le nom de l'entreprise, le nom et le message de chaque modèle.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await publishTemplates(initial.tenantId, revision, checked.data);
      if (result.revision == null) { setError(result.error); return; }
      setBank(checked.data);
      setRevision(result.revision);
      setStatus("Modèles de l'entreprise enregistrés.");
    } catch { setError("Enregistrement impossible. Vérifiez votre connexion."); }
    finally { setBusy(false); }
  }
  return (
    <>
    <div className="@container/templates print:[container-type:normal]">
    <div className="grid items-start gap-4 @min-[48rem]/templates:grid-cols-[320px_minmax(0,1fr)] print:block">
      <div className="no-print space-y-4 rounded-card border border-border bg-surface p-4 text-sm">
        <p>Les bons existants gardent leur présentation.</p>
        <div className="grid gap-2">
          {bank.models.map(m => (
            <Button variant="outline" type="button" key={m.id} aria-pressed={model.id === m.id} onClick={() => select(m.id)}
              className="h-auto justify-start gap-2 p-4 text-left whitespace-normal">
              <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: m.ink }} />
              <span className="min-w-0 flex-1 break-words">{m.title || "Sans titre"}</span>
              {bank.preferred === m.id && <Badge size="sm">Par défaut</Badge>}
            </Button>
          ))}
        </div>
        {admin ? (
          <fieldset disabled={busy} className="grid min-w-0 gap-4">
            <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={bank.preferred === selected}
              onClick={() => change({ preferred: selected })}>Définir par défaut</Button>
            <Button type="button" size="sm" variant="outline" disabled={bank.models.length >= 20} onClick={() => {
              const id = crypto.randomUUID();
              change({ models: [...bank.models, { ...model, id, title: model.title.slice(0, 39) + " - copie" }] });
              select(id);
            }}>Dupliquer</Button>
            </div>
            <Field>
              <FieldLabel htmlFor="order-template-title">Nom du modèle</FieldLabel>
              <Input id="order-template-title" maxLength={48} value={model.title} onChange={e => update({ title: e.target.value })} />
            </Field>
            <Field>
              <FieldLabel htmlFor="order-template-layout">Présentation</FieldLabel>
              <NativeSelect id="order-template-layout" value={model.layout} onChange={e => update({ layout: e.target.value as Model["layout"] })}>
                {Object.entries(layouts).map(([id, title]) => <option value={id} key={id}>{title}</option>)}
              </NativeSelect>
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field>
                <FieldLabel htmlFor="order-template-ink">Principale</FieldLabel>
                <input id="order-template-ink" type="color" className={colorField} value={model.ink} onChange={e => update({ ink: e.target.value })} />
              </Field>
              <Field>
                <FieldLabel htmlFor="order-template-accent">Accent</FieldLabel>
                <input id="order-template-accent" type="color" className={colorField} value={model.accent} onChange={e => update({ accent: e.target.value })} />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="order-template-message">Confirmation de commande</FieldLabel>
              <Textarea id="order-template-message" rows={5} maxLength={240} value={model.message} onChange={e => update({ message: e.target.value })} />
            </Field>
            <Disclosure id="identite" className="scroll-mt-24" contentClassName="grid gap-4" defaultOpen={showIdentity} label="Identité et logo de l'entreprise">
              <p className="text-muted-foreground">Imprimées sur les nouveaux devis et bons de commande.</p>
              <Field>
                <FieldLabel htmlFor="order-template-logo">Logo PNG ou JPEG (4 Mo maximum)</FieldLabel>
                <FilePicker id="order-template-logo" accept="image/jpeg,image/png" file={null} onFile={file => void (async () => {
                  if (!file) return;
                  setBusy(true);
                  try { change({ company: { ...bank.company, logo: await logoData(file) } }); }
                  catch { setError("Logo illisible ou trop volumineux. Choisissez un PNG ou JPEG plus petit."); }
                  finally { setBusy(false); }
                })()} />
              </Field>
              {bank.company.logo && <Button variant="ghost" type="button" onClick={() => change({ company: { ...bank.company, logo: "" } })}>Retirer le logo</Button>}
              {Object.entries(fields).map(([field, label]) => (
                <Field key={field}>
                  <FieldLabel htmlFor={`order-template-${field}`}>{label}</FieldLabel>
                  <Input id={`order-template-${field}`} maxLength={field === "name" ? 200 : 100} value={bank.company[field as keyof typeof fields]}
                    onChange={e => change({ company: { ...bank.company, [field]: e.target.value } })} />
                </Field>
              ))}
            </Disclosure>
            {!bank.company.siren && <p>Complétez les mentions légales de l&apos;entreprise avant le premier envoi.</p>}
          </fieldset>
        ) : <p className="text-muted-foreground">Modifiables par un administrateur.</p>}
      </div>
      <div className="min-w-0">
        <div className="no-print flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-4 text-sm">Exemple
            <NativeSelect size="sm" value={count} onChange={e => setCount(Number(e.target.value))}>
              <option value="1">1 ligne</option><option value="10">10 lignes</option><option value="44">44 lignes</option>
            </NativeSelect>
          </label>
          <Button type="button" variant="outline" onClick={() => window.print()}>Imprimer l&apos;exemple</Button>
        </div>
        <Example model={model} bank={bank} count={count} />
      </div>
    </div>
    </div>
    {admin ? (
      <StickyActionBar className="no-print" label="Enregistrement des modèles" status={status}>
        {/* An alert of its own, beside the live status: read once. */}
        {error ? <Alert variant="danger" className="basis-full py-2">{error}</Alert> : null}
        <Button type="button" loading={busy} onClick={save}>Enregistrer les modèles</Button>
      </StickyActionBar>
    ) : null}
    </>
  );
}
