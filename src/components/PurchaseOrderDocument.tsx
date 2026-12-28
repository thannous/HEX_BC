"use client";

import Link from "next/link";
import { useId, useState } from "react";

import { formatEUR } from "@/lib/money";
import { formatDecimalInput, parseRateBp } from "@/lib/numeric-input/parsers";
import { formatOrderQuantity } from "@/lib/purchase-orders/quantities";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  BusinessDocumentBrandHeader,
  BusinessDocumentFooter,
  BusinessDocumentFrame,
} from "@/components/documents/BusinessDocumentPrimitives";
import { formatLotPrice, signedLineAmount } from "@/lib/purchase-orders/order-lines";
import {
  PURCHASE_ORDER_AMOUNT_LINE_DESIGNATIONS,
  PURCHASE_ORDER_DELIVERY_MODE_LABELS,
  type PurchaseOrderAmountKind,
  type PurchaseOrderDeliveryMode,
  type PurchaseOrderLineKind,
} from "@/lib/purchase-orders/line-kinds";
import { normalizeDocumentIssuerDisplay } from "@/lib/documents/issuer-display";

import { companyLines } from "@/lib/purchase-orders/template-display";
import type { OrderTemplate } from "@/lib/purchase-orders/templates";
import { OrderBrand, OrderSheetV1 } from "@/components/documents/OrderSheetV1";
import styles from "./PurchaseOrderDocument.module.css";

export const PURCHASE_ORDER_TAX_RATE_ERROR = "saisissez un taux de TVA de 0 à 100 %, avec au maximum deux décimales.";

export type SupplierData = {
  id?: string;
  name: string;
  address?: string | null;
  postal_code?: string | null;
  city?: string | null;
  contact_name?: string | null;
  phone?: string | null;
  email?: string | null;
  siret?: string | null;
  vat_number?: string | null;
  payment_terms?: string | null;
};

export type DeliverySiteData = {
  id?: string;
  name: string;
  project_code?: string | null;
  address?: string | null;
  postal_code?: string | null;
  city?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
};

export type OrderItemData = {
  key: string;
  designation: string;
  reference?: string | null;
  quantity: number;
  quantityInput?: string;
  unit: string | null;
  priceUnit: string | null;
  unitReadOnly?: boolean;
  validationError?: string | null;
  unitPriceInput?: string;
  unitPriceHtCents: number;
  taxRateBp?: number;
  taxRateInput?: string;
  lineTotalHtCents: number;
  /** TI-691: the price is for this many units (« 3,40 € les 100 »); one unit when absent. */
  pricePer?: number;
  /** TI-691: an article (when absent), the supplier's shipping, or a global discount that subtracts. */
  lineKind?: PurchaseOrderLineKind;
  /** TI-691, on screen only: the request line this line comes from. */
  origin?: { href: string; label: string } | null;
  /** TI-691, on screen only: what its cost is imputed to (« Affaire », « Frais généraux · EPI »). */
  imputation?: string | null;
  /** TI-691: the retained quote's price, which the edit screen does not change. */
  priceReadOnly?: boolean;
  checkoutCharge?: boolean;
};

export type SupplierOption = { id: string; name: string };
export type SiteOption = { id: string; name: string; project_code?: string | null };

export type PurchaseOrderDocumentProps = {
  template?: OrderTemplate | null;
  editable?: boolean;

  issuerName: string;
  issuerRole: string;
  issuerPhone?: string;
  issuerEmail?: string;
  orderDate: string;

  reference?: string;

  supplier: SupplierData | null;
  supplierId?: string;
  supplierReadOnly?: boolean;
  /** Why the supplier cannot be changed; the estimate's preparation when not said. */
  supplierReadOnlyNote?: string;
  onSupplierChange?: (id: string) => void;
  supplierOptions?: SupplierOption[];
  onSupplierCreate?: () => void;
  isSupplierCreateDisabled?: boolean;

  deliveryEditor?: React.ReactNode;
  deliverySite: DeliverySiteData | null;
  deliverySiteId?: string;
  onDeliverySiteChange?: (id: string) => void;
  siteOptions?: SiteOption[];
  onDeliverySiteCreate?: () => void;
  isDeliverySiteCreateDisabled?: boolean;

  // Commande faite depuis une demande de matériel (TI-691)
  /** The affaire the order is for; its site address is printed when it is delivered there. */
  affaire?: { name: string; address?: string | null } | null;
  /** How an order without a delivery site is delivered; it then replaces the site and its choice. */
  deliveryMode?: PurchaseOrderDeliveryMode | null;
  /** Edit: adds the supplier's shipping or a global discount. */
  onAmountLineAdd?: (kind: PurchaseOrderAmountKind) => void;

  expectedDeliveryDate?: string | null;
  onExpectedDeliveryDateChange?: (date: string) => void;

  notes?: string | null;
  onNotesChange?: (notes: string) => void;

  items: OrderItemData[];
  onItemChange?: (key: string, field: string, value: string | number) => void;
  onItemRemove?: (key: string) => void;
  onItemAdd?: () => void;
  onApplyTaxRate?: (taxRateBp: number) => void;

  totalHtCents: number;
  totalTaxCents: number;
  totalTtcCents: number;
  totalsPending?: boolean;
};

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

const BLANK_DELIVERY_SITE_NAMES = new Set([
  "non applicable",
  "retrait comptoir",
]);

function shouldHideDeliveryDetails(site: DeliverySiteData | null): boolean {
  if (!site) return true;
  const normalizedName = site.name.trim().toLowerCase();
  return BLANK_DELIVERY_SITE_NAMES.has(normalizedName);
}

function hasDeliveryDetails(site: DeliverySiteData): boolean {
  return Boolean(
    site.address ||
      site.postal_code ||
      site.city ||
      site.contact_name ||
      site.contact_phone
  );
}

function resolveItemDesignation(item: OrderItemData): string {
  const designation = item.designation?.trim();
  if (designation) return designation;
  const reference = item.reference?.trim();
  return reference || "-";
}

/** Shipping or discount: an amount of the order, typed as such, with no unit and no quantity to count. */
function amountKindOf(item: OrderItemData): PurchaseOrderAmountKind | null {
  return item.lineKind === "shipping" || item.lineKind === "discount" ? item.lineKind : null;
}

function centsInput(cents: number): string {
  return cents ? (cents / 100).toFixed(2).replace(".", ",") : "";
}

const MAX_NOTES_LINES = 3;

function clampLines(value: string, maxLines: number): string {
  const normalized = value.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length <= maxLines) return normalized;
  return lines.slice(0, maxLines).join("\n");
}

export function PurchaseOrderDocument(props: PurchaseOrderDocumentProps) {
  if (props.template && !props.editable) return <OrderSheetV1 {...props} template={props.template} />;
  return <OrderFormOrLegacyDocument {...props} />;
}

function OrderFormOrLegacyDocument({
  template,
  editable = false,
  issuerName,
  issuerRole,
  issuerPhone,
  issuerEmail,
  orderDate,
  reference,
  supplier,
  supplierId,
  supplierReadOnly = false,
  supplierReadOnlyNote = "Fournisseur conservé depuis la préparation du devis",
  onSupplierChange,
  supplierOptions = [],
  onSupplierCreate,
  isSupplierCreateDisabled = false,
  deliveryEditor,
  deliverySite,
  deliverySiteId,
  onDeliverySiteChange,
  siteOptions = [],
  onDeliverySiteCreate,
  isDeliverySiteCreateDisabled = false,
  affaire = null,
  deliveryMode = null,
  onAmountLineAdd,
  expectedDeliveryDate,
  onExpectedDeliveryDateChange,
  notes,
  onNotesChange,
  items,
  onItemChange,
  onItemRemove,
  onItemAdd,
  onApplyTaxRate,
  totalHtCents,
  totalTaxCents,
  totalTtcCents,
  totalsPending = false,
}: PurchaseOrderDocumentProps) {
  const confirm = useConfirm();
  const [bulkTaxInput, setBulkTaxInput] = useState("");
  const bulkTaxErrorId = useId();
  const lineErrorIdPrefix = useId();
  const bulkTaxRateBp = parseRateBp(bulkTaxInput);
  const bulkTaxInvalid = bulkTaxInput.trim() !== "" && bulkTaxRateBp === null;
  const hasEditableLines = items.some((item) => !item.checkoutCharge);
  const hasProtectedLines = items.some((item) => item.checkoutCharge);
  // On screen, while the order is written: what the supplier's record lacks is said in one line.
  const supplierAddress = [supplier?.address, [supplier?.postal_code, supplier?.city].filter(Boolean).join(" ")].filter(Boolean).join("\n");
  const supplierMissing = supplier ? [
    supplierAddress ? null : "adresse",
    supplier.contact_name ? null : "nom du contact",
    supplier.phone ? null : "téléphone",
    supplier.email ? null : "e-mail",
  ].filter((entry) => entry !== null) : [];
  const showTaxRates = editable || items.some((item) => item.taxRateBp !== undefined);

  async function applyTaxRate() {
    if (!hasEditableLines || bulkTaxRateBp === null || !onApplyTaxRate) return;

    const enteredRates = new Set(items.map((item) => item.taxRateBp));
    enteredRates.delete(undefined);
    const replacesRate = items.some(
      (item) => !item.checkoutCharge && item.taxRateBp !== undefined && item.taxRateBp !== bulkTaxRateBp,
    );

    if (enteredRates.size > 1 && replacesRate) {
      const affectedLines = hasProtectedLines ? "Les lignes modifiables" : "Toutes les lignes";
      const rate = formatDecimalInput(bulkTaxRateBp / 100);
      const confirmed = await confirm({
        title: "Remplacer les taux de TVA saisis ?",
        description: `Ce bon contient plusieurs taux de TVA. ${affectedLines} passeront à ${rate} %.`,
        confirmLabel: "Remplacer les taux",
      });
      if (!confirmed) return;
    }

    onApplyTaxRate(bulkTaxRateBp);
  }

  const showDeliveryDetails =
    deliverySite &&
    !shouldHideDeliveryDetails(deliverySite) &&
    hasDeliveryDetails(deliverySite);
  // An order made from a request has no site: its delivery mode says where it goes, and is not chosen here.
  const deliveredByMode = !deliverySite && deliveryMode !== null;
  const issuerDisplay = normalizeDocumentIssuerDisplay({
    issuerName,
    issuerRole,
    issuerEmail,
  });

  return (
    <BusinessDocumentFrame className={styles.document}>
      <div className={`${styles.heading} mb-6 print:mb-3 print:break-inside-avoid`}>
        {template ? <OrderBrand company={template.company} /> : <BusinessDocumentBrandHeader />}

        <div className="mt-5 grid grid-cols-[240px_minmax(0,1fr)_190px] items-start gap-x-5 print:mt-2 print:grid-cols-[250px_minmax(0,1fr)_110px] print:gap-x-3">
          <div className="min-w-0 text-sm print:text-xs print:leading-tight">
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Émis par
            </p>
            <p className="text-lg font-bold leading-tight text-brand-blue print:text-sm">
              {issuerDisplay.displayName}
            </p>
            {issuerDisplay.displayRole && (
              <p className="text-muted-foreground">{issuerDisplay.displayRole}</p>
            )}
            {issuerPhone && <p className="text-muted-foreground">{issuerPhone}</p>}
            {issuerDisplay.displayEmail && (
              <p className="text-muted-foreground [overflow-wrap:anywhere]">
                {issuerDisplay.displayEmail}
              </p>
            )}
            <p className="mt-2 text-xs font-medium text-muted-foreground">
              Le {formatDate(orderDate)}
            </p>
          </div>

          <div className="min-w-0 justify-self-center pt-3 text-center print:pt-2">
            <h2 className="mb-2 whitespace-nowrap text-[30px] font-black uppercase tracking-tight text-foreground print:mb-1 print:text-[25px]">
              Bon de Commande
            </h2>
            <p className="inline-block rounded-control border border-border bg-surface-subtle px-4 py-1.5 font-mono text-xs uppercase tracking-wide text-muted-foreground">
              REF :{" "}
              <span className="font-bold text-brand-orange">
                {reference ?? "À la création"}
              </span>
            </p>
          </div>

          {/* Espace pour équilibrer */}
          <div className="min-w-0" />
        </div>
      </div>

      <div className="mb-8 grid grid-cols-2 gap-8 print:mb-3 print:gap-5">
        <div className="purchase-order-party-card flex flex-col justify-between rounded-card border border-border bg-surface-subtle p-6 print:p-3">
          <div>
            <h3 className="mb-4 text-center text-xs font-bold uppercase tracking-wide text-brand-orange print:mb-2">
              Fournisseur
            </h3>
            {editable ? (
              <div className="flex flex-col gap-2">
                <select
                  aria-label="Fournisseur"
                  aria-describedby={supplierReadOnly ? "purchase-order-supplier-readonly" : undefined}
                  className="doc-select w-full text-2xl font-extrabold text-brand-blue"
                  value={supplierId ?? ""}
                  onChange={(e) => onSupplierChange?.(e.target.value)}
                  disabled={supplierReadOnly}
                  required
                >
                  <option value="">Choisir…</option>
                  {supplierOptions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                {supplierReadOnly ? (
                  <p id="purchase-order-supplier-readonly" className="text-xs text-muted-foreground">
                    {supplierReadOnlyNote}
                  </p>
                ) : null}
                {onSupplierCreate ? (
                  <button
                    type="button"
                    className="text-sm font-semibold text-primary hover:underline disabled:opacity-60 disabled:hover:no-underline"
                    onClick={onSupplierCreate}
                    disabled={isSupplierCreateDisabled}
                  >
                    + Ajouter un fournisseur
                  </button>
                ) : null}
              </div>
            ) : (
              <p className="mb-2 text-2xl font-extrabold leading-tight text-foreground print:mb-1 print:text-base">
                {supplier?.name ?? "-"}
              </p>
            )}
            {editable && supplier ? (
              <div aria-live="polite" className="mt-4 space-y-4 break-words text-sm text-foreground">
                {supplierAddress ? <div>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Adresse</p>
                  <p className="whitespace-pre-line">{supplierAddress}</p>
                </div> : null}
                {supplier.contact_name || supplier.phone || supplier.email ? <div>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Contact fournisseur</p>
                  {supplier.contact_name ? <p className="font-semibold">{supplier.contact_name}</p> : null}
                  {supplier.phone ? <p>{supplier.phone}</p> : null}
                  {supplier.email ? <p>{supplier.email}</p> : null}
                </div> : null}
                {supplierMissing.length > 0 ? (
                  <p className="text-muted-foreground">Non renseigné : {supplierMissing.join(", ")}</p>
                ) : null}
                {(supplier.siret || supplier.vat_number || supplier.payment_terms) && <div>
                  {supplier.siret && <p>SIRET - {supplier.siret}</p>}
                  {supplier.vat_number && <p>TVA - {supplier.vat_number}</p>}
                  {supplier.payment_terms && <p>Règlement - {supplier.payment_terms}</p>}
                </div>}
                <Link href="/dashboard/suppliers" target="_blank" rel="noopener" className="inline-block text-xs font-semibold text-primary hover:underline">
                  Gérer les fournisseurs ↗
                </Link>
              </div>
            ) : supplier && (
              <>
                {supplier.address && (
                  <p className="text-[15px] font-semibold leading-snug text-secondary-foreground print:text-xs">{supplier.address}</p>
                )}
                <p className="text-[15px] font-semibold leading-snug text-secondary-foreground print:text-xs">
                  {supplier.postal_code} {supplier.city}
                </p>
                {supplier.contact_name && (
                  <p className="mt-4 text-[15px] font-semibold leading-snug text-secondary-foreground print:mt-2 print:text-xs">
                    Contact {supplier.contact_name}
                  </p>
                )}
                {supplier.phone && (
                  <p className="text-[15px] font-semibold leading-snug text-secondary-foreground print:text-xs">{supplier.phone}</p>
                )}
                {supplier.email && (
                  <p className="text-[15px] font-semibold leading-snug text-secondary-foreground print:text-xs">{supplier.email}</p>
                )}
              </>
            )}
          </div>
        </div>

        <div className="purchase-order-party-card rounded-card border border-border bg-surface-subtle p-6 print:p-3">
          <h3 className="mb-4 text-center text-xs font-bold uppercase tracking-wide text-brand-orange print:mb-2">
            informations livraison
          </h3>
          <div className="space-y-4 print:space-y-1">
            {affaire ? (
              <div>
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  affaire
                </p>
                  <p className="text-[15px] font-semibold leading-snug text-foreground break-words print:text-xs">{affaire.name}</p>
              </div>
            ) : null}
            <div>
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Livraison le
                </p>
                {!editable &&
                  (expectedDeliveryDate === "TBD" ? (
                    <div className="delivery-badge-orange print-color-adjust">
                      <span className="text-base font-semibold uppercase tracking-wide">
                        À déterminer
                      </span>
                    </div>
                  ) : expectedDeliveryDate ? (
                    <div className="delivery-badge-orange print-color-adjust">
                      <span className="text-base font-semibold uppercase tracking-wide">
                        {formatDate(expectedDeliveryDate)}
                      </span>
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">Non définie</p>
                  ))}
              </div>
              {editable ? (
                <div className="mt-2 flex flex-col gap-2">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded-tag border-slate-300 text-brand-orange focus:ring-brand-orange"
                      checked={expectedDeliveryDate === "TBD"}
                      onChange={(e) => {
                        if (e.target.checked) {
                          onExpectedDeliveryDateChange?.("TBD");
                        } else {
                          onExpectedDeliveryDateChange?.("");
                        }
                      }}
                    />
                    <span className="text-sm font-medium text-foreground-secondary">Date de livraison à déterminer</span>
                  </label>
                  {expectedDeliveryDate !== "TBD" && (
                    <input
                      type="date"
                      aria-label="Date de livraison"
                      className="doc-input w-full rounded-control border border-slate-300 bg-white px-3 py-2 text-base font-semibold text-brand-blue"
                      value={expectedDeliveryDate ?? ""}
                      onChange={(e) => onExpectedDeliveryDateChange?.(e.target.value)}
                    />
                  )}
                </div>
              ) : null}
            </div>
            {deliveryEditor ?? <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {deliveredByMode ? "mode de livraison" : "adresse"}
              </p>
              {deliveredByMode && deliveryMode ? (
                <div className="text-[15px] font-medium leading-snug text-secondary-foreground print:text-xs">
                  <p className="font-semibold text-foreground">{PURCHASE_ORDER_DELIVERY_MODE_LABELS[deliveryMode]}</p>
                  {deliveryMode === "site" && affaire?.address?.trim() ? (
                    <p className="mt-1 whitespace-pre-line">{affaire.address}</p>
                  ) : null}
                </div>
              ) : null}
              {editable && !deliveredByMode ? (
                <div className="mb-2 flex flex-col gap-2">
                <select
                  aria-label="Chantier de livraison"
                  className="doc-select w-full text-base font-bold text-brand-blue"
                  value={deliverySiteId ?? ""}
                  onChange={(e) => onDeliverySiteChange?.(e.target.value)}
                  required
                >
                  <option value="">Choisir…</option>
                  {siteOptions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.project_code ? `${s.project_code} - ` : ""}
                      {s.name}
                    </option>
                  ))}
                </select>
                  {onDeliverySiteCreate ? (
                    <button
                      type="button"
                      className="text-left text-sm font-semibold text-primary hover:underline disabled:opacity-60 disabled:hover:no-underline"
                      onClick={onDeliverySiteCreate}
                      disabled={isDeliverySiteCreateDisabled}
                    >
                      + Ajouter un chantier
                    </button>
                  ) : null}
                </div>
              ) : null}
              {showDeliveryDetails && (
                <div className="text-[15px] font-medium leading-snug text-secondary-foreground print:text-xs">
                  {deliverySite.address && (
                    <p className="whitespace-pre-line">{deliverySite.address}</p>
                  )}
                  {(deliverySite.postal_code || deliverySite.city) && (
                    <p>
                      {deliverySite.postal_code} {deliverySite.city}
                    </p>
                  )}
                  <p className="mb-1 mt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground print:mt-1">
                    contact sur site
                  </p>
                  {deliverySite.contact_name || deliverySite.contact_phone ? (
                    <p>
                      {deliverySite.contact_name ?? deliverySite.contact_phone}
                      {deliverySite.contact_name && deliverySite.contact_phone
                        ? ` : ${deliverySite.contact_phone}`
                        : ""}
                    </p>
                  ) : (
                    <p className="text-muted-foreground">-</p>
                  )}
                </div>
              )}
            </div>}
          </div>
        </div>
      </div>

      <div className="mb-6 rounded-card border border-border bg-surface p-5 print:mb-3 print:p-3">
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-brand-blue print:mb-1">
            Instructions complémentaires
          </h3>
          {editable ? (
            <textarea
              aria-label="Instructions complémentaires"
              className="doc-input min-h-[60px] w-full resize-none whitespace-pre-wrap text-sm leading-snug text-secondary-foreground print:min-h-[40px] print:text-xs"
              placeholder="Informations complémentaires, consignes de livraison…"
              rows={MAX_NOTES_LINES}
              value={notes ?? ""}
              onChange={(e) => {
                const nextValue = clampLines(e.target.value, MAX_NOTES_LINES);
                onNotesChange?.(nextValue);
              }}
            />
          ) : (
            <p className="min-h-[40px] whitespace-pre-wrap text-sm leading-snug text-secondary-foreground print:min-h-0 print:text-xs">
              {notes ?? ""}
            </p>
          )}
      </div>

      {editable && onApplyTaxRate && hasEditableLines ? (
        <div className="no-print mb-3 flex flex-wrap items-end gap-3">
          <label className="flex items-center gap-2 text-sm font-medium">
            Taux de TVA à appliquer (%)
            <Input
              type="text"
              inputMode="decimal"
              size="sm"
              className="w-24 text-right tabular-nums"
              placeholder="Ex. 5,5"
              value={bulkTaxInput}
              onChange={(event) => setBulkTaxInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void applyTaxRate();
                }
              }}
              aria-invalid={bulkTaxInvalid || undefined}
              aria-describedby={bulkTaxInvalid ? bulkTaxErrorId : undefined}
            />
          </label>
          <Button
            type="button"
            variant="outline"
            disabled={bulkTaxRateBp === null}
            onClick={() => void applyTaxRate()}
          >
            {hasProtectedLines ? "Appliquer aux lignes modifiables" : "Appliquer à toutes les lignes"}
          </Button>
          {bulkTaxInvalid ? (
            <p id={bulkTaxErrorId} className="w-full text-xs text-danger first-letter:uppercase">{PURCHASE_ORDER_TAX_RATE_ERROR}</p>
          ) : null}
        </div>
      ) : null}
      <div className="mb-6 overflow-x-auto rounded-card border border-border shadow-sm print:mb-3 print:overflow-visible print:shadow-none">
        <table className="w-full">
          <thead>
            <tr className="table-head bg-brand-blue text-left text-xs font-bold uppercase tracking-wide text-white print-color-adjust">
              <th className="px-6 py-4 align-middle whitespace-nowrap print:px-4 print:py-2">Désignation</th>
              <th className="w-24 px-3 py-4 text-center align-middle whitespace-nowrap print:w-12 print:px-2 print:py-2">Qté</th>
              <th className="w-24 px-3 py-4 text-center align-middle whitespace-nowrap print:w-12 print:px-2 print:py-2">Unité</th>
              <th className="w-28 px-3 py-4 text-right align-middle whitespace-nowrap print:w-24 print:px-2 print:py-2">P.U. HT</th>
              {showTaxRates ? <th scope="col" className="w-20 px-3 py-4 text-right align-middle whitespace-nowrap print:w-16 print:px-2 print:py-2">TVA (%)</th> : null}
              <th className="w-32 px-4 py-4 text-right align-middle whitespace-nowrap print:w-28 print:px-2 print:py-2">Total HT</th>
              {editable && <th className="w-12 px-4 py-4 align-middle"></th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border text-[15px] print:text-foreground">
            {items.map((item, index) => {
              const amountKind = amountKindOf(item);
              const pricePer = item.pricePer && item.pricePer > 1 ? item.pricePer : 1;
              const lineEditable = editable && !item.checkoutCharge;
              const priceEditable = lineEditable && !item.priceReadOnly;
              const taxRate = item.taxRateBp === undefined ? "" : formatDecimalInput(item.taxRateBp / 100);
              const taxRateInvalid = item.taxRateInput !== undefined && item.taxRateBp === undefined;
              const lineErrorId = `${lineErrorIdPrefix}-line-error-${index + 1}`;
              return (
              <tr
                key={item.key}
                className={editable ? "doc-table-row-editable" : ""}
              >
                <td className="px-6 py-4 font-medium text-foreground break-words print:px-4 print:[overflow-wrap:anywhere] print:text-foreground">
                  {amountKind ? (
                    <span className="mb-1 mr-2 inline-flex rounded-full border border-border bg-surface-subtle px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-brand-blue">
                      {PURCHASE_ORDER_AMOUNT_LINE_DESIGNATIONS[amountKind]}
                    </span>
                  ) : null}
                  {lineEditable ? (
                    <input
                      type="text"
                      className="doc-input w-full"
                      aria-label={`Désignation, ligne ${index + 1}`}
                      placeholder="Désignation"
                      value={item.designation}
                      onChange={(e) =>
                        onItemChange?.(item.key, "designation", e.target.value)
                      }
                      required
                    />
                  ) : (
                    resolveItemDesignation(item)
                  )}
                  {editable && item.checkoutCharge ? (
                    <p className="mt-1 text-xs font-normal text-muted-foreground">Montant réparti dans Panier en ligne</p>
                  ) : null}
                  {item.reference?.trim() && item.designation?.trim() ? (
                    <p className="mt-1 text-xs font-normal text-muted-foreground">Réf. {item.reference}</p>
                  ) : null}
                  {item.origin || item.imputation ? (
                    // Ours, not the supplier's: printing the screen leaves them out.
                    <p className="no-print mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-xs font-normal text-muted-foreground">
                      {item.origin ? (
                        <Link
                          href={item.origin.href}
                          className="font-medium text-primary underline-offset-2 hover:underline focus-visible:rounded-tag focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          {item.origin.label}
                        </Link>
                      ) : null}
                      {item.imputation ? <span>{item.imputation.replaceAll(" · ", " - ")}</span> : null}
                    </p>
                  ) : null}
                  {editable && item.validationError ? (
                    <span id={lineErrorId} className="sr-only">
                      {item.validationError}
                    </span>
                  ) : null}
                </td>
                <td className="w-24 px-3 py-4 text-center font-bold print:w-12 print:px-2">
                  {editable && !amountKind ? (
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={`Quantité, ligne ${index + 1}`}
                      aria-describedby={item.validationError ? lineErrorId : undefined}
                      className="doc-input w-full min-w-16 text-center tabular-nums"
                      value={item.quantityInput ?? formatOrderQuantity(item.quantity)}
                      onChange={(e) => onItemChange?.(item.key, "quantity", e.target.value)}
                      required
                    />
                  ) : (
                    formatOrderQuantity(item.quantity)
                  )}
                </td>
                <td className="w-24 px-3 py-4 text-center text-sm print:w-12 print:px-2">
                  {amountKind ? (
                    <span className="text-muted-foreground">-</span>
                  ) : editable && !item.unitReadOnly ? (
                    <input
                      type="text"
                      aria-label={`Unité, ligne ${index + 1}`}
                      aria-describedby={item.validationError ? lineErrorId : undefined}
                      className="doc-input w-full min-w-16 text-center"
                      placeholder="Unité à confirmer"
                      value={item.unit ?? ""}
                      onChange={(e) => onItemChange?.(item.key, "unit", e.target.value)}
                    />
                  ) : (
                    <span title={editable && item.unitReadOnly ? "Unité conservée depuis le devis validé" : undefined}>
                      {item.unit || "Unité à confirmer"}
                    </span>
                  )}
                </td>
                <td className="w-28 px-3 py-4 text-right print:w-24 print:px-2">
                  {priceEditable ? (
                    <input
                      type="text"
                      className="doc-input w-20 text-right"
                      aria-label={amountKind ? `Montant HT, ligne ${index + 1}` : `Prix unitaire HT, ligne ${index + 1}`}
                      aria-describedby={amountKind && item.validationError ? lineErrorId : undefined}
                      inputMode="decimal"
                      placeholder="0,00"
                      value={item.unitPriceInput ?? centsInput(item.unitPriceHtCents)}
                      onChange={(e) =>
                        onItemChange?.(item.key, "unitPriceEuros", e.target.value)
                      }
                    />
                  ) : amountKind ? (
                    formatEUR(signedLineAmount(item.unitPriceHtCents, item.lineKind))
                  ) : (
                    formatLotPrice(item.unitPriceHtCents, pricePer)
                  )}
                  {amountKind === "discount" && priceEditable ? (
                    <p className="mt-1 text-xs font-normal text-muted-foreground">déduite du total</p>
                  ) : amountKind || pricePer > 1 ? null : (
                    <p className="mt-1 text-xs font-normal text-muted-foreground">
                      {item.priceUnit ? `par ${item.priceUnit}` : "Unité du prix à confirmer"}
                    </p>
                  )}
                </td>
                {showTaxRates ? (
                  <td className="w-20 px-3 py-4 text-right tabular-nums whitespace-nowrap print:w-16 print:px-2">
                    {lineEditable && item.taxRateInput !== undefined ? (
                      <Input
                        type="text"
                        inputMode="decimal"
                        size="sm"
                        className="w-16 px-2 text-right tabular-nums"
                        aria-label={`Taux de TVA (%), ligne ${index + 1}`}
                        aria-invalid={taxRateInvalid || undefined}
                        aria-describedby={taxRateInvalid ? lineErrorId : undefined}
                        value={item.taxRateInput}
                        onChange={(event) => onItemChange?.(item.key, "taxRateInput", event.target.value)}
                      />
                    ) : taxRate ? `${taxRate} %` : "-"}
                  </td>
                ) : null}
                <td className="w-32 px-4 py-4 text-right font-bold print:w-28 print:px-2">
                  {item.validationError ? "À vérifier" : formatEUR(signedLineAmount(item.lineTotalHtCents, item.lineKind))}
                </td>
                {editable && (
                  <td className="px-4 py-4">
                    <button
                      type="button"
                      disabled={!lineEditable}
                      className="doc-remove-btn text-danger hover:text-danger disabled:invisible"
                      onClick={() => onItemRemove?.(item.key)}
                      aria-label={`Supprimer la ligne ${index + 1}`}
                    >
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                      >
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  </td>
                )}
              </tr>
              );
            })}
          </tbody>
        </table>
        {editable && (
          <div className="border-t border-border bg-surface-subtle px-6 py-3">
            <button
              type="button"
              className="text-sm font-medium text-brand-orange hover:underline"
              onClick={onItemAdd}
            >
              + Ajouter une ligne
            </button>
            {onAmountLineAdd ? (
              <>
                <button
                  type="button"
                  className="ml-5 text-sm font-medium text-brand-orange hover:underline"
                  onClick={() => onAmountLineAdd("shipping")}
                >
                  + Ajouter un port
                </button>
                <button
                  type="button"
                  className="ml-5 text-sm font-medium text-brand-orange hover:underline"
                  onClick={() => onAmountLineAdd("discount")}
                >
                  + Ajouter une remise
                </button>
              </>
            ) : null}
          </div>
        )}
      </div>

      <div className="contents print:block print:break-inside-avoid">
        <div className="mb-8 flex justify-end print:mb-3">
          <div className="w-full max-w-[320px] space-y-2">
            <div className="rounded-card border border-border overflow-hidden">
              {/* Total HT - Highlighted for B2B */}
              <div className="flex justify-between items-center px-5 py-3 bg-brand-blue print-color-adjust print:py-2">
                <span className="text-xs font-bold uppercase tracking-wide text-white/80">
                  Total HT
                </span>
                <span className="text-xl font-bold text-white">
                  {totalsPending ? "-" : formatEUR(totalHtCents)}
                </span>
              </div>
              <div className="flex justify-between items-center px-5 py-2 bg-surface-subtle border-b border-border print:py-1">
                <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  TVA
                </span>
                <span className="text-sm font-medium text-slate-600">
                  {totalsPending ? "-" : formatEUR(totalTaxCents)}
                </span>
              </div>
              <div className="flex justify-between items-center px-5 py-2 bg-surface-subtle print:py-1">
                <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Total TTC
                </span>
                <span className="text-sm font-semibold text-slate-600">
                  {totalsPending ? "-" : formatEUR(totalTtcCents)}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="note-container mb-12 rounded-r-card p-5 print-color-adjust print:mb-3 print:p-3">
          <div className="flex items-center gap-4">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-orange/15 text-brand-orange print:size-6">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="16" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12.01" y2="8" />
              </svg>
            </div>
            <p className="text-sm font-medium leading-relaxed text-slate-600 print:text-xs">
              {template?.model.message ?? "Merci de confirmer la bonne prise en compte de ce bon de commande et de valider les dates de livraison le cas échéant."}
            </p>
          </div>
        </div>

        {template ? (
          <div className="text-center text-xs text-muted-foreground">
            {companyLines(template.company).map((line, i) => <p key={i}>{line}</p>)}
          </div>
        ) : <BusinessDocumentFooter />}
      </div>
    </BusinessDocumentFrame>
  );
}
