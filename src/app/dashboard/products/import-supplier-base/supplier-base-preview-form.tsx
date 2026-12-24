"use client";

import dynamic from "next/dynamic";
import { useMemo, useState, type FormEvent } from "react";

import { fetchApi } from "@/components/catalogue/api";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { FilePicker } from "@/components/ui/file-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import type {
  SupplierBaseGap, SupplierBaseGroup, SupplierBasePlannedRow, SupplierBasePreview, SupplierBaseRow,
} from "@/lib/catalogue/supplier-base-contract";
import { SUPPLIER_BASE_FILE_TOO_LARGE, SUPPLIER_BASE_MAX_FILE_BYTES } from "@/lib/catalogue/supplier-base-limits";
import { userErrorMessage } from "@/lib/http/user-error-message";
import type { ReviewedDpgfZone } from "@/lib/imports/pdf-zone-contract";
import { SUPPLIER_PDF_CURRENCIES } from "@/lib/imports/supplier-pdf-columns";
import { pluralCount } from "@/lib/text/plural";

const TabularPdfRegionEditor = dynamic(() => import("@/components/imports/TabularPdfRegionEditor").then((module) => module.TabularPdfRegionEditor));
const SUPPLIER_PDF_PREVIEW = "/api/catalogue/supplier-base/pdf-preview";
const SUPPLIER_EXCEL_PREVIEW = "/api/catalogue/supplier-base/preview";
const pdfZoneKey = ({ page, box }: ReviewedDpgfZone) => `${page}:${box.x}:${box.y}:${box.width}:${box.height}`;

const GROUPS = [
  { key: "known", label: "Références connues" },
  { key: "proposed", label: "Rapprochements proposés" },
  { key: "new", label: "Nouveaux articles potentiels" },
] as const;
const ISSUE_LABELS = {
  missing_supplier: "Fournisseur manquant",
  missing_designation: "Désignation manquante",
  missing_reference: "Référence manquante",
  duplicate_reference: "Référence en double chez ce fournisseur",
  supplier_differs_from_sheet: "Le fournisseur indiqué sur la ligne diffère du nom de la feuille",
  invalid_price: "Prix illisible",
  text_price: "Le prix est enregistré comme texte dans Excel",
  zero_price: "Prix à zéro, motif à confirmer",
  inexact_price: "Le prix pour 100 comporte une fraction de centime",
  price_cents_overflow: "Prix supérieur au montant maximal du catalogue",
  missing_price_date: "Date du prix manquante",
  invalid_price_date: "Date du prix illisible",
  future_price_date: "Date du prix dans le futur",
  inactive_price_same_date: "Un prix désactivé existe à cette date",
  different_price_same_date: "Une offre catalogue diffère à la même date",
  unknown_price_unit: "Unité de prix à préciser",
  invalid_packaging_quantity: "Quantité par conditionnement illisible ou invalide",
  invalid_packaging_price: "Prix du conditionnement illisible",
  packaging_price_mismatch: "Le prix du conditionnement diffère du prix multiplié par sa quantité",
  missing_currency: "Devise à préciser",
  currency_conflict: "Les devises indiquées diffèrent",
  unsupported_currency: "Ce prix nécessite un contrôle dans sa devise d’origine",
};
const GAP_LABELS = {
  dimension_unknown: "Dimension à confirmer",
  material_unknown: "Matière à confirmer",
  unit_unknown: "Unité à confirmer",
  unit_mismatch: "Unités différentes",
  type_unknown: "Type d’article à confirmer",
  precision_check: "Nuance ou norme à vérifier",
  draft_article: "Article en brouillon",
  missing_article: "Article de la référence introuvable",
  pending_reference: "Référence déjà à vérifier",
  archived_article_or_reference: "Article ou référence archivé",
  article_not_editable: "Article hors de vos droits de modification",
  ambiguous_reference: "Plusieurs articles portent déjà cette référence chez ce fournisseur",
  supplier_reference_exists: "Ce fournisseur a déjà une référence pour cet article",
  supplier_reference_inactive: "La référence de ce fournisseur est inactive",
  packaging_differs: "Conditionnements différents",
  same_supplier_same_article: "Plusieurs lignes pour le même article, une seule référence possible",
} satisfies Record<SupplierBaseGap, string>;
const FRAGILE_LABELS = {
  old_version_missing_document: "Ancienne version, document manquant",
  ocr_scan: "Lecture OCR",
  price_per_100: "Prix pour 100 indiqué par le fournisseur",
};
const PRICE_ACTION_LABELS = {
  none: null,
  add: "Prix à ajouter",
  skip: "Date égale ou antérieure au prix existant",
  review: "Prix à vérifier",
  per_lot: "Prix pour 100 à confirmer",
};
const SKIPPED_SHEET_LABELS = {
  index: "Sommaire",
  summary: "Récapitulatif",
  rental: "Locations",
  hidden: "Feuille masquée",
};
const UNRESOLVED_LABELS = {
  unknown: "Fournisseur inconnu",
  ambiguous: "Plusieurs fournisseurs possibles",
  inactive_alias: "Nom associé à un fournisseur inactif",
  missing_name: "Nom à renseigner",
};
const MONEY = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const DATE = new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeZone: "UTC" });
const number = (value: number) => value.toLocaleString("fr-FR");
const dateLabel = (date: string) => DATE.format(new Date(`${date}T00:00:00Z`));
const sourceKey = (sheet: string, row: number) => JSON.stringify([sheet, row]);

type PreviewLookup = {
  articles: Map<string, SupplierBasePreview["articles"][number]>;
  workbookRows: Map<string, SupplierBaseRow>;
};

function supplierLabel(supplier: SupplierBaseGroup) {
  return supplier.supplier_label ?? (supplier.workbook_names.join(", ") || "Fournisseur sans nom");
}

function lotUnitLabel(unit: string | null) {
  if (!unit) return "unités";
  if (/^(pce|pc|pcs)$/iu.test(unit)) return "pièces";
  return unit.replace(/^(pièce|unité|jour|forfait|bouteille|rouleau|sachet|sac|pack)$/iu, "$1s");
}

function PreviewRow({ item, lookup }: { item: SupplierBasePlannedRow; lookup: PreviewLookup }) {
  const { row, known_reference, proposals, gaps, price_action, different_catalogue_price, assembly_matches } = item;
  const article = known_reference ? lookup.articles.get(known_reference.article_id) : undefined;
  const action = PRICE_ACTION_LABELS[price_action];
  return (
    <tr className="border-t border-border align-top [&>td]:px-4 [&>td]:py-2 [&>th]:px-4 [&>th]:py-2 [&>:first-child]:pl-6 [&>:last-child]:pr-6">
      <th scope="row" className="w-[30%] text-left font-normal">
        <div className="break-words font-medium">{row.designation ?? "Désignation manquante"}</div>
        {row.supplier_reference && <div className="break-all font-mono text-xs">{row.supplier_reference}</div>}
        <div className="text-xs text-muted-foreground">{row.sheet}, ligne {row.row}</div>
      </th>
      <td className="w-[23%]">
        {row.price
          ? <div>
              {row.price.unit_decimal.replace(".", ",")} €{row.price_unit ? ` / ${row.price_unit}` : " par unité"}
              {row.price.per === 100 && row.price.amount_cents !== null && (
                <div className="text-xs text-muted-foreground">
                  {MONEY.format(row.price.amount_cents / 100)} pour 100 {lotUnitLabel(row.price_unit)}
                </div>
              )}
            </div>
          : <div className="break-words text-muted-foreground">
              {row.price_text === undefined ? "Sans prix exploitable" : `Cellule de prix « ${row.price_text} »`}
            </div>}
        {different_catalogue_price && (
          <div className="break-words text-xs text-muted-foreground">
            Catalogue à la même date · {MONEY.format(different_catalogue_price.amount_cents / 100)} / {different_catalogue_price.unit}
          </div>
        )}
        {row.price_date && <div>{dateLabel(row.price_date)}</div>}
        {row.currency && row.currency !== "EUR" && <div>Devise {row.currency}</div>}
        {!row.price && row.currency !== undefined && row.price_unit && <div>Unité source · {row.price_unit}</div>}
        {row.document && <div className="break-words text-muted-foreground">
          {"text" in row.document ? row.document.text : `${row.document.kind} ${row.document.number}`}
        </div>}
        {(row.packaging_label || row.packaging_quantity !== null) && (
          <div className="break-words">
            {row.packaging_label ?? "Conditionnement"}
            {row.packaging_quantity !== null ? ` (× ${number(row.packaging_quantity)})` : ""}
          </div>
        )}
        {action && <div className="mt-1 text-xs text-muted-foreground">{action}</div>}
      </td>
      <td>
        {article && (
          <div className="break-words">
            {article.designation}{article.reference ? ` · ${article.reference}` : ""}
            {known_reference?.latest_price_date && (
              <div className="text-xs text-muted-foreground">Dernier prix actif le {dateLabel(known_reference.latest_price_date)}</div>
            )}
          </div>
        )}
        {proposals.length > 0 && (
          <ul className="space-y-2">
            {proposals.map((proposal) => {
              const key = proposal.source === "catalogue" ? proposal.article_id : sourceKey(proposal.sheet, proposal.row);
              const target = proposal.source === "catalogue" ? lookup.articles.get(key) : undefined;
              const peer = proposal.source === "workbook" ? lookup.workbookRows.get(key) : undefined;
              return <li key={key}>
                <div className="break-words font-medium">{target?.designation ?? peer?.designation}</div>
                <div className="break-words text-xs text-muted-foreground">
                  {proposal.source === "catalogue"
                    ? target?.reference ? `Catalogue · ${target.reference}` : "Catalogue"
                    : `${peer?.supplier_name ? `${peer.supplier_name} · ` : ""}${proposal.sheet}, ligne ${proposal.row}`}
                </div>
                {proposal.gaps.length > 0 && <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
                  {proposal.gaps.map((gap) => <li key={gap}>{GAP_LABELS[gap]}</li>)}
                </ul>}
              </li>;
            })}
          </ul>
        )}
        {assembly_matches?.length ? <ul className="space-y-1">
          {assembly_matches.map(({ id, name, unit, unit_mismatch }) => <li key={id} className="break-words">
            Ouvrage · {name}{unit ? ` · ${unit}` : ""}
            {unit_mismatch && <div className="text-xs text-muted-foreground">Unité différente de celle du tarif</div>}
          </li>)}
        </ul> : null}
        {row.fragile && <Badge variant="warning" size="sm" className="my-1">À vérifier</Badge>}
        {(gaps.length > 0 || row.issues.length > 0 || row.fragile) && (
          <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
            {row.fragile_reasons.map((reason) => <li key={reason}>{FRAGILE_LABELS[reason]}</li>)}
            {row.issues.map((issue) => <li key={issue}>{ISSUE_LABELS[issue]}</li>)}
            {gaps.map((gap) => <li key={gap}>{GAP_LABELS[gap]}</li>)}
          </ul>
        )}
        {(row.observations || row.source_file_text) && (
          <details className="mt-1 break-words text-xs text-muted-foreground">
            <summary className="cursor-pointer">Provenance et observations</summary>
            {row.source_file_text && <p>{row.source_file_text}</p>}
            {row.observations && <p>{row.observations}</p>}
          </details>
        )}
      </td>
    </tr>
  );
}

function PreviewGroup({ label, rows, lookup }: { label: string; rows: SupplierBasePlannedRow[]; lookup: PreviewLookup }) {
  return (
    <RegisterCard flush title={label} fact={pluralCount(rows.length, "ligne")}>
      <RegisterTableScroll label={label}>
        <table aria-label={label} className="sheet-table w-full min-w-[42rem] table-fixed border-collapse text-sm">
          <thead className="text-left">
            <tr className="[&>th]:px-4 [&>th]:py-2 [&>:first-child]:pl-6 [&>:last-child]:pr-6">
              <th scope="col">Ligne source</th>
              <th scope="col">Prix et conditionnement</th>
              <th scope="col">Rapprochement et points à vérifier</th>
            </tr>
          </thead>
          <tbody>{rows.map((row) => <PreviewRow key={sourceKey(row.row.sheet, row.row.row)} item={row} lookup={lookup} />)}</tbody>
        </table>
      </RegisterTableScroll>
    </RegisterCard>
  );
}

export function SupplierBasePreviewForm() {
  const [file, setFile] = useState<File | null>(null);
  const [zones, setZones] = useState<ReviewedDpgfZone[]>([]);
  const [pdfSupplierName, setPdfSupplierName] = useState("");
  const [effectiveDate, setEffectiveDate] = useState("");
  const [currency, setCurrency] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SupplierBasePreview | null>(null);
  const [selectedKey, setSelectedKey] = useState("");
  const pdfFile = file && /\.pdf$/iu.test(file.name) ? file : null;
  const lookup = useMemo<PreviewLookup>(() => {
    const workbookRows = new Map<string, SupplierBaseRow>();
    for (const supplier of preview?.suppliers ?? []) {
      for (const { key } of GROUPS) {
        for (const { row } of supplier[key]) workbookRows.set(sourceKey(row.sheet, row.row), row);
      }
    }
    return {
      articles: new Map(preview?.articles.map((article) => [article.id, article])),
      workbookRows,
    };
  }, [preview]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || pending) return;
    setError(null);
    setPreview(null);
    if (file.size > SUPPLIER_BASE_MAX_FILE_BYTES) {
      setError(pdfFile ? "Choisissez un tarif PDF de 4 Mo au plus." : SUPPLIER_BASE_FILE_TOO_LARGE);
      return;
    }
    if (pdfFile && !zones.length) {
      setError("Relisez au moins une zone du PDF.");
      return;
    }
    setPending(true);
    try {
      let plan: SupplierBasePreview;
      if (pdfFile) {
        plan = await fetchApi<SupplierBasePreview>(SUPPLIER_PDF_PREVIEW, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ file_name: pdfFile.name, supplier_name: pdfSupplierName, zones,
            ...(effectiveDate && { effective_date: effectiveDate }), ...(currency && { currency }) }),
        });
      } else {
        const body = new FormData();
        body.set("file", file);
        plan = await fetchApi<SupplierBasePreview>(SUPPLIER_EXCEL_PREVIEW, { method: "POST", body });
      }
      setSelectedKey(plan.suppliers[0]?.key ?? "");
      setPreview(plan);
    } catch (reason) {
      setError(userErrorMessage(reason, "Aperçu indisponible."));
    } finally {
      setPending(false);
    }
  }

  const supplier = preview?.suppliers.find(({ key }) => key === selectedKey);
  const unresolved = preview?.suppliers.flatMap((entry) => entry.resolution === "recognized"
    ? [] : [{ entry, reason: UNRESOLVED_LABELS[entry.resolution] }]) ?? [];
  const readingNotes = preview ? preview.sheet_warnings.length + preview.skipped_sheets.length : 0;
  return (
    <div className="space-y-6">
      <form action={pdfFile ? SUPPLIER_PDF_PREVIEW : SUPPLIER_EXCEL_PREVIEW} method="post" encType="multipart/form-data"
        onSubmit={upload} className="flex flex-wrap items-end gap-4 rounded-card border border-border bg-surface p-6">
        <div className="min-w-0 space-y-1">
          <Label htmlFor="supplier-base-file">Classeur Excel ou tarif PDF (4 Mo max.)</Label>
          <FilePicker
            id="supplier-base-file"
            name={pdfFile ? undefined : "file"}
            accept=".xlsx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={pending}
            file={file}
            onFile={(next) => {
              setFile(next);
              setZones([]);
              setPdfSupplierName("");
              setEffectiveDate("");
              setCurrency("");
              setError(null);
              setPreview(null);
            }}
          />
        </div>
        {pdfFile && <fieldset className="basis-full space-y-4">
          <legend className="sr-only">Tarifs du PDF</legend>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="supplier-pdf-supplier">Fournisseur (obligatoire)</Label>
              <Input id="supplier-pdf-supplier" name="supplier_name" value={pdfSupplierName} maxLength={200} required disabled={pending}
                onChange={(event) => { setPdfSupplierName(event.target.value); setPreview(null); }} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="supplier-pdf-date">Date d’effet sur le PDF</Label>
              <Input id="supplier-pdf-date" name="effective_date" type="date" value={effectiveDate} disabled={pending}
                onChange={(event) => { setEffectiveDate(event.target.value); setPreview(null); }} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="supplier-pdf-currency">Devise sur le PDF</Label>
              <NativeSelect id="supplier-pdf-currency" name="currency" value={currency} disabled={pending}
                onChange={(event) => { setCurrency(event.target.value); setPreview(null); }}>
                <option value="">Lire dans le tableau</option>
                {SUPPLIER_PDF_CURRENCIES.map((code) => <option key={code}>{code}</option>)}
              </NativeSelect>
            </div>
          </div>
          <TabularPdfRegionEditor loadFile={async () => pdfFile} tableKind="supplier-prices"
            disabled={pending || pdfFile.size > SUPPLIER_BASE_MAX_FILE_BYTES || zones.length >= 12}
            onAccept={(zone) => {
              const key = pdfZoneKey(zone);
              setZones((current) => [...current.filter((entry) => pdfZoneKey(entry) !== key), zone]);
              setError(null);
              setPreview(null);
            }} />
          {zones.length ? <ul className="space-y-1 text-sm">
            {zones.map((zone, index) => <li key={pdfZoneKey(zone)} className="flex items-center gap-2">
              <span>Page {zone.page} · {zone.rows.length === 1 ? "1 ligne relue" : `${zone.rows.length} lignes relues`}</span>
              <Button type="button" size="xs" variant="ghost" disabled={pending} aria-label={`Retirer la zone ${index + 1} de la page ${zone.page}`}
                onClick={() => { setZones((current) => current.filter((entry) => pdfZoneKey(entry) !== pdfZoneKey(zone))); setPreview(null); }}>
                Retirer
              </Button>
            </li>)}
          </ul> : null}
        </fieldset>}
        <Button type="submit" disabled={!file || pending}>{pending ? "Lecture en cours…" : pdfFile ? "Proposer les rapprochements" : "Prévisualiser"}</Button>
      </form>
      {error && <Alert variant="danger" role="alert">{error}</Alert>}
      {preview && supplier && (
        <>
          <p role="status" className="text-sm text-muted-foreground">{pluralCount(preview.row_count, "ligne lue", "lignes lues")}</p>
          {unresolved.length > 0 && (
            <Alert variant="warning" hideIcon>
              <p className="font-semibold">Fournisseurs à associer</p>
              <ul className="mt-1 list-disc space-y-1 pl-4">
                {unresolved.map(({ entry, reason }) => (
                  <li key={entry.key}>
                    {supplierLabel(entry)} · {reason}
                    {entry.candidates.length > 0 ? ` (${entry.candidates.map(({ label }) => label).join(", ")})` : ""}
                  </li>
                ))}
              </ul>
            </Alert>
          )}
          <div className="max-w-md space-y-1">
            <Label htmlFor="supplier-base-group">Fournisseur</Label>
            <NativeSelect id="supplier-base-group" value={supplier.key} onChange={(event) => setSelectedKey(event.target.value)}>
              {preview.suppliers.map((entry) => (
                <option key={entry.key} value={entry.key}>{supplierLabel(entry)}</option>
              ))}
            </NativeSelect>
          </div>
          {readingNotes > 0 ? (
            <Disclosure label="Lecture du fichier" count={number(readingNotes)}>
              <ul className="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
                {preview.sheet_warnings.map(({ sheet, missing_optional_columns }) => (
                  <li key={`columns-${sheet}`}>{sheet} · colonnes facultatives absentes : {missing_optional_columns.join(", ")}</li>
                ))}
                {preview.skipped_sheets.map(({ name, reason }) => (
                  <li key={`skipped-${name}`}>{name} · feuille ignorée ({SKIPPED_SHEET_LABELS[reason].toLowerCase()})</li>
                ))}
              </ul>
            </Disclosure>
          ) : null}
          {GROUPS.filter(({ key }) => supplier[key].length > 0).map(({ key, label }) => <PreviewGroup key={key} label={label} rows={supplier[key]} lookup={lookup} />)}
        </>
      )}
    </div>
  );
}
