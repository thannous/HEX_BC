import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { invoiceAmounts, planSchema, type Company, type Invoice, type Plan } from "@/lib/finance/plan";
import { posts, postKeys } from "@/lib/finance/metrics";
import { centsEditorValue, parseEuroToCents } from "@/lib/money";
import { formatDecimalInput, parseQuantity } from "@/lib/numeric-input/parsers";
import { eur, muted, releaseNames, stateNames, type Edit } from "./shared";

const titles = {
  company: "Données entreprise",
  jobs: "Suivi de rentabilité",
  flows: "Flux de trésorerie",
  invoices: "Situation ou facture",
  guarantees: "Retenue ou caution",
};

const money = (n: number | null | undefined) => centsEditorValue(n ?? null, "EUR");

function Field({
  label,
  name,
  value,
  kind = "money",
  required = false,
}: {
  label: string;
  name: string;
  value?: string | number | null;
  kind?: "money" | "qty" | "date" | "text";
  required?: boolean;
}) {
  const numeric = kind === "money" || kind === "qty";
  return (
    <label className="grid min-w-0 content-start gap-1 text-sm">
      {label}
      <Input
        name={name}
        required={required}
        type={kind === "date" ? "date" : "text"}
        maxLength={name === "comment" ? 360 : kind === "text" ? 100 : 24}
        autoComplete="off"
        inputMode={numeric ? "decimal" : undefined}
        defaultValue={
          typeof value === "number" ? (kind === "money" ? money(value) : formatDecimalInput(value)) : (value ?? "")
        }
      />
    </label>
  );
}

function Choice({
  label,
  name,
  options,
  value,
}: {
  label: string;
  name: string;
  options: Record<string, string>;
  value?: string;
}) {
  return (
    <label className="grid min-w-0 content-start gap-1 text-sm">
      {label}
      <NativeSelect name={name} defaultValue={value}>
        {Object.entries(options).map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </NativeSelect>
    </label>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0 space-y-3 border-t border-border pt-3">
      <legend className="pr-3 text-sm font-medium">{title}</legend>
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

function CompanyFields({ c }: { c: Company }) {
  return (
    <>
      <Group title="Solde rapproché · fin de journée">
        <Field label="Date de situation" name="day" kind="date" value={c.day} required />
        <Field label="Solde disponible (€)" name="balance" value={c.balance} />
        <Field label="Seuil de sécurité (€)" name="threshold" value={c.threshold} />
      </Group>
      <Group title="Résultat d’exploitation après frais de structure">
        <Field label="Clôture de l’exercice" name="closing" kind="date" value={c.closing} />
        <Field label="Budget annuel (€)" name="target" value={c.target} />
        <Field label="Réalisé à la date de situation (€)" name="realized" value={c.realized} />
        <Field label="Prévision du reste de l’exercice (€)" name="remaining" value={c.remaining} />
      </Group>
      <Group title="Travail signé sur les 90 prochains jours">
        <Field label="Heures planifiées" name="signedHours" kind="qty" value={c.signedHours} />
        <Field label="Heures productives disponibles" name="capacity" kind="qty" value={c.capacity} />
        <Field label="Marge attendue sur ces travaux (€)" name="contribution" value={c.contribution} />
      </Group>
      <Group title="Exploitation">
        <Field label="Flux net des 12 derniers mois (€)" name="operatingCash" value={c.operatingCash} />
        <Field label="Besoin en fonds de roulement (€)" name="capital" value={c.capital} />
        <Field label="BFR du mois précédent (€)" name="previousCapital" value={c.previousCapital} />
      </Group>
    </>
  );
}

function JobFields({ item: j, source }: Extract<Edit, { kind: "jobs" }>) {
  return (
    <>
      <Group title="Marché signé, avenants inclus">
        <Field label="Affaire" name="name" kind="text" value={j?.name ?? source?.name.slice(0, 100)} required />
        <Field label="Montant signé HT (€)" name="sales" value={j?.sales ?? source?.sales} required />
      </Group>
      {source && (
        <p className={muted}>
          {source.origin} · {eur(source.sales)} HT · Déboursé {eur(source.cost)} · Commandes visibles{" "}
          {eur(source.orders)} HT. Ces repères restent distincts des coûts saisis.
        </p>
      )}
      <Group title="Coûts directs HT · prévision = réalisé + reste à faire">
        {postKeys.map((key) => (
          <div key={key} className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
            <Field label={posts[key] + " · budget (€)"} name={key + "Budget"} value={j?.[key].budget} required />
            <Field
              label={posts[key] + " · prévu (€)"}
              name={key + "Forecast"}
              value={j?.[key].forecast}
              required
            />
          </div>
        ))}
      </Group>
      <Field label="Explication des écarts" name="comment" kind="text" value={j?.comment} />
      <Group title="Rendement de pose · facultatif">
        <Field label="Unité (m, pièce…)" name="unit" kind="text" value={j?.production?.unit} />
        <Field label="Quantité réalisée" name="delivered" kind="qty" value={j?.production?.delivered} />
        <Field label="Quantité restante" name="left" kind="qty" value={j?.production?.left} />
        <Field label="Heures consommées" name="spent" kind="qty" value={j?.production?.spent} />
        <Field label="Coût horaire chargé (€)" name="hourlyCost" value={j?.production?.hourlyCost} />
      </Group>
    </>
  );
}

function InvoicePreview({ invoice }: { invoice: Invoice | undefined }) {
  const [values, setValues] = useState({
    ht: money(invoice?.ht),
    vat: money(invoice?.vat ?? 0),
    retention: money(invoice?.retention ?? 0),
  });
  const ht = parseEuroToCents(values.ht),
    vat = parseEuroToCents(values.vat),
    retention = parseEuroToCents(values.retention);
  const a =
    ht !== null &&
    ht > 0 &&
    ht <= 100_000_000_000 &&
    vat !== null &&
    retention !== null &&
    vat >= 0 &&
    vat <= 10000 &&
    retention >= 0 &&
    retention <= 10000
      ? invoiceAmounts({ ht, vat, retention, paid: 0 })
      : null;
  return (
    <div
      onChange={(event) => {
        const field = event.target;
        if (field instanceof HTMLInputElement && Object.hasOwn(values, field.name))
          setValues({ ...values, [field.name]: field.value });
      }}
    >
      <Group title="Montant de la situation · hors cumul antérieur">
        <Field label="Montant HT (€)" name="ht" value={invoice?.ht} required />
        <Field label="TVA (%)" name="vat" value={invoice?.vat ?? 0} required />
        <Field label="Retenue sur le TTC (%)" name="retention" value={invoice?.retention ?? 0} required />
        <Field label="Déjà encaissé hors retenue (€)" name="paid" value={invoice?.paid ?? 0} required />
      </Group>
      <p className="mt-3 rounded-control bg-muted p-3 text-sm tabular-nums" aria-live="polite">
        {a
          ? "Net à payer · " + eur(a.gross) + " TTC − " + eur(a.retained) + " de retenue = " + eur(a.net)
          : "Renseignez le montant HT et les taux."}
      </p>
    </div>
  );
}

function Fields({ edit, plan }: { edit: Edit; plan: Plan }) {
  if (edit.kind === "company") return <CompanyFields c={plan.company} />;
  if (edit.kind === "jobs") return <JobFields {...edit} />;
  if (edit.kind === "flows")
    return (
      <Group title="Hors factures clients et retenues déjà saisies">
        <Field label="Libellé" name="name" kind="text" value={edit.item?.name} required />
        <Field label="Date du mouvement" name="day" kind="date" value={edit.item?.day} required />
        <Choice
          label="Sens"
          name="direction"
          options={{ out: "Décaissement", in: "Encaissement" }}
          value={(edit.item?.value ?? 0) > 0 ? "in" : "out"}
        />
        <Field
          label="Montant positif (€)"
          name="value"
          value={edit.item ? Math.abs(edit.item.value) : null}
          required
        />
      </Group>
    );
  const i = edit.item;
  return (
    <>
      <Group title="Identification">
        <Field label="Affaire ou client" name="name" kind="text" value={i?.name} required />
        <Field label="Référence unique" name="reference" kind="text" value={i?.reference} required />
      </Group>
      {edit.kind === "invoices" ? (
        <>
          <InvoicePreview invoice={edit.item} />
          <Group title="Suivi du règlement · sans émission ni envoi">
            <Choice label="État" name="state" options={stateNames} value={edit.item?.state} />
            <Field label="Échéance contractuelle" name="due" kind="date" value={edit.item?.due} />
            <Field label="Encaissement prévu" name="expected" kind="date" value={edit.item?.expected} />
          </Group>
        </>
      ) : (
        <Group title="Garantie hors factures déjà renseignées">
          <Choice
            label="Nature"
            name="kind"
            options={{ retention: "Retenue", bond: "Caution bancaire" }}
            value={edit.item?.kind}
          />
          <Field label="Montant (€)" name="value" value={edit.item?.value} required />
        </Group>
      )}
      <Group title={edit.kind === "invoices" ? "Si une retenue s’applique" : "Libération"}>
        <Choice label="Libération" name="release" options={releaseNames} value={i?.release} />
        <Field label="Date à vérifier ou confirmée" name="releaseDay" kind="date" value={i?.releaseDay} />
      </Group>
    </>
  );
}

function draft(edit: Edit, data: FormData) {
  const text = (key: string) => String(data.get(key) ?? "").trim();
  const day = (key: string) => text(key) || null;
  const number = (key: string, qty = false) => {
    if (!text(key)) return null;
    const value = qty ? parseQuantity(text(key)) : parseEuroToCents(text(key));
    if (value === null)
      throw new Error("Vérifiez les nombres. Deux décimales au maximum pour les montants et les taux.");
    return value;
  };
  if (edit.kind === "company")
    return {
      day: text("day"),
      balance: number("balance"),
      threshold: number("threshold"),
      closing: day("closing"),
      realized: number("realized"),
      remaining: number("remaining"),
      target: number("target"),
      operatingCash: number("operatingCash"),
      capital: number("capital"),
      previousCapital: number("previousCapital"),
      capacity: number("capacity", true),
      signedHours: number("signedHours", true),
      contribution: number("contribution"),
    };
  const common = { id: edit.item?.id ?? crypto.randomUUID(), name: text("name") };
  if (edit.kind === "flows") {
    const value = number("value");
    if (!value || value <= 0) throw new Error("Saisissez un montant strictement positif.");
    return { ...common, value: text("direction") === "out" ? -value : value, day: day("day") };
  }
  if (edit.kind === "jobs") {
    const pair = (key: string) => ({ budget: number(key + "Budget"), forecast: number(key + "Forecast") });
    const production = ["unit", "delivered", "left", "spent", "hourlyCost"].some((k) => text(k))
      ? {
          unit: text("unit"),
          delivered: number("delivered", true),
          left: number("left", true),
          spent: number("spent", true),
          hourlyCost: number("hourlyCost"),
        }
      : null;
    return {
      ...common,
      projectId: edit.item?.projectId ?? edit.source?.id ?? null,
      sales: number("sales"),
      labor: pair("labor"),
      purchases: pair("purchases"),
      subcontract: pair("subcontract"),
      other: pair("other"),
      comment: text("comment"),
      production,
    };
  }
  const doc = { ...common, reference: text("reference"), release: text("release"), releaseDay: day("releaseDay") };
  if (edit.kind === "guarantees") return { ...doc, kind: text("kind"), value: number("value") };
  return {
    ...doc,
    ht: number("ht"),
    vat: number("vat"),
    retention: number("retention"),
    paid: number("paid"),
    state: text("state"),
    due: day("due"),
    expected: day("expected"),
  };
}

export function Editor({
  edit,
  plan,
  close,
  save,
  example,
}: {
  edit: Edit;
  plan: Plan;
  close: () => void;
  save: (p: Plan) => Promise<void>;
  example: boolean;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    try {
      const row = removing ? null : draft(edit, new FormData(event.currentTarget));
      let input: unknown;
      if (edit.kind === "company") input = { ...plan, company: row };
      else {
        const rows = plan[edit.kind];
        input = {
          ...plan,
          [edit.kind]: edit.item
            ? rows.flatMap<unknown>((r) => (r.id !== edit.item?.id ? [r] : row ? [row] : []))
            : [...rows, row],
        };
      }
      const result = planSchema.safeParse(input);
      if (!result.success) {
        const issue = result.error.issues[0];
        setError(
          issue.code === "custom"
            ? issue.message
            : issue.path.includes("production")
              ? "Complétez tous les champs de rendement ou laissez-les tous vides."
              : "Vérifiez les montants, les taux, les dates et les quantités. Utilisez zéro pour un coût nul.",
        );
        return;
      }
      setBusy(true);
      await save(result.data);
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Impossible d’enregistrer la saisie.");
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{titles[edit.kind]}</DialogTitle>
          <DialogDescription>
            {example
              ? "Exemple fictif · Modifications temporaires."
              : "Données partagées avec la direction de votre société."}{" "}
            {edit.kind === "company" ? "Laissez vides les données inconnues." : ""}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-5" onSubmit={submit} autoComplete="off">
          <fieldset className="min-w-0 space-y-5" disabled={busy || removing}>
            <Fields edit={edit} plan={plan} />
          </fieldset>
          <div className="sticky -bottom-6 -mx-1 space-y-2 border-t border-border bg-surface px-1 py-3">
            {error && (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            )}
            {removing && (
              <p role="alert" className="text-sm">
                Retirer cette ligne et ses effets du suivi financier ?
              </p>
            )}
            <DialogFooter>
              {edit.kind !== "company" && edit.item && !removing && (
                <Button
                  variant="ghost"
                  type="button"
                  className="sm:mr-auto"
                  disabled={busy}
                  onClick={() => setRemoving(true)}
                >
                  Retirer
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => (removing ? setRemoving(false) : close())}
              >
                Annuler
              </Button>
              <Button type="submit" variant={removing ? "danger-solid" : "primary"} loading={busy}>
                {removing ? "Confirmer le retrait" : example ? "Appliquer à l’exemple" : "Enregistrer"}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
