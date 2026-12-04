import "server-only";

import { z } from "zod";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { badRequest, mapSupabaseError, payloadTooLarge } from "@/lib/http/api-response";
import { SUPPLIER_PDF_CURRENCIES, supplierPdfColumn, type SupplierPdfColumn } from "@/lib/imports/supplier-pdf-columns";
import { normalizeDecimalInputText } from "@/lib/numeric-input/parsers";
import { unitsDiffer } from "@/lib/material-requests/matching";
import { readAllRows } from "@/lib/supabase/read-all";
import { foldWords } from "@/lib/text/fold";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";

import type { SupplierBaseRow, SupplierBaseWorkbook } from "./supplier-base-contract";
import { buildSupplierBasePreview } from "./supplier-base-plan-server";
import { readSupplierBasePrice } from "./supplier-base-prices";
import type { SupplierPdfPreviewRequest } from "./supplier-pdf-contract";

const currencyTokens = `\\p{Sc}|${SUPPLIER_PDF_CURRENCIES.join("|")}|EUROS?`;
const currencyPrefix = new RegExp(`^(${currencyTokens})\\s*(?=[-+−–—0-9.,(])`, "iu");
const currencySuffix = new RegExp(`\\s*(${currencyTokens})$`, "iu");

function currencyOf(text: string | null) {
  const code = text?.trim().toUpperCase();
  if (code === "€" || code === "EURO" || code === "EUROS") return "EUR";
  if (code === "£") return "GBP";
  return code && /^[A-Z]{3}$/u.test(code) ? code : null;
}

function priceDate(text: string | null, fallback: string | undefined) {
  if (!text) return fallback ?? null;
  const local = text.match(/^(\d{2})[/.](\d{2})[/.](\d{4})$/u);
  const iso = local ? `${local[3]}-${local[2]}-${local[1]}` : text;
  return z.iso.date().safeParse(iso).success ? iso : null;
}

export function readSupplierPdfWorkbook(input: SupplierPdfPreviewRequest, today: string): SupplierBaseWorkbook {
  const rows: SupplierBaseRow[] = [];
  for (const [zoneIndex, zone] of input.zones.entries()) {
    const positions = new Map<SupplierPdfColumn, number>();
    for (const [index, header] of zone.headers.entries()) {
      const column = supplierPdfColumn(header);
      if (!column) continue;
      if (positions.has(column)) throw badRequest(`Deux colonnes « ${header} » ont le même rôle à la page ${zone.page}.`);
      positions.set(column, index);
    }
    if (!positions.has("designation") || !positions.has("price")) {
      throw badRequest(`Page ${zone.page}, vérifiez les en-têtes Désignation et Prix unitaire HT.`);
    }
    const priceHeader = zone.headers[positions.get("price")!];
    const headerCurrency = priceHeader.replace(/[\p{P}\s]+$/gu, "").match(currencySuffix)?.[1] ?? null;
    for (const [index, cells] of zone.rows.entries()) {
      const get = (column: SupplierPdfColumn) => cells[positions.get(column) ?? -1]?.trim() || null;
      const designation = get("designation");
      const reference = get("reference");
      const amount = get("price");
      if (!designation && !reference && !amount) continue;

      const unit = get("unit");
      const unitCode = normalizeMeasurementUnit(unit).unitCode;
      const dateText = get("date");
      const date = priceDate(dateText, input.effective_date);
      const printedCurrencies = [get("currency"), amount?.match(currencyPrefix)?.[1], amount?.match(currencySuffix)?.[1], headerCurrency]
        .filter((token): token is string => Boolean(token)).map(currencyOf);
      const currencies = new Set([...printedCurrencies, input.currency].filter((code): code is string => Boolean(code)));
      const currency = currencies.values().next().value ?? null;
      const currencyConflict = printedCurrencies.includes(null) || currencies.size > 1;
      const issues: SupplierBaseRow["issues"] = [];
      if (!designation) issues.push("missing_designation");
      if (!reference) issues.push("missing_reference");
      if (!unitCode) issues.push("unknown_price_unit");
      if (!date) issues.push(dateText ? "invalid_price_date" : "missing_price_date");
      if (date && date > today) issues.push("future_price_date");
      if (currencyConflict) issues.push("currency_conflict");
      else if (!currency) issues.push("missing_currency");
      else if (currency !== "EUR") issues.push("unsupported_currency");
      const value = amount ? normalizeDecimalInputText(amount.replace(currencyPrefix, "").replace(currencySuffix, "")) : null;
      const validAmount = value !== null && !value.startsWith("-");
      const comparable = currency === "EUR" && !currencyConflict;
      const price = comparable && validAmount ? readSupplierBasePrice(value, 1) : null;
      if (!validAmount) issues.push("invalid_price");
      if (price?.issue) issues.push(price.issue);
      rows.push({
        sheet: `Page ${zone.page} · zone ${zoneIndex + 1}`, row: index + 1, supplier_name: input.supplier_name,
        supplier_reference: reference, designation, currency, price: price?.price ?? null,
        ...(amount && { price_text: amount }), price_unit: unit, price_unit_code: unitCode,
        price_date: date, document: { text: `${input.file_name}, page ${zone.page}` },
        packaging_label: null, packaging_quantity: null, observations: null, source_file_text: null,
        fragile: zone.method === "ocr", fragile_reasons: zone.method === "ocr" ? ["ocr_scan"] : [], issues,
      });
    }
  }
  if (!rows.length) throw badRequest("Les zones sélectionnées ne contiennent aucun tarif.");
  if (rows.length > 1000) throw payloadTooLarge("Répartissez les tarifs PDF en sélections de 1 000 lignes au plus.");
  return { rows, skipped_sheets: [], sheet_warnings: [], grouped_sheets: [], today };
}

export async function buildSupplierPdfPreview(context: AuthenticatedTenantContext, input: SupplierPdfPreviewRequest) {
  const workbook = readSupplierPdfWorkbook(input, new Date().toISOString().slice(0, 10));
  const [preview, assemblies] = await Promise.all([
    buildSupplierBasePreview(context, workbook),
    readAllRows(() => context.supabase.from("estimate_assemblies").select("id,name,unit", { count: "exact" })
      .eq("tenant_id", context.tenantId), { concurrency: 4 }),
  ]);
  if (assemblies.error) throw mapSupabaseError(assemblies.error, "Impossible de relire les ouvrages du catalogue.");
  const byName = new Map<string, NonNullable<typeof assemblies.data>>();
  for (const assembly of assemblies.data ?? []) {
    const key = foldWords(assembly.name);
    const current = byName.get(key) ?? [];
    if (current.length < 5) current.push(assembly);
    byName.set(key, current);
  }
  for (const supplier of preview.suppliers) {
    for (const plan of [...supplier.known, ...supplier.proposed, ...supplier.new]) {
      const exact = plan.row.designation ? byName.get(foldWords(plan.row.designation)) : undefined;
      if (exact?.length) plan.assembly_matches = exact.map((assembly) => ({ ...assembly,
        unit_mismatch: unitsDiffer(plan.row.price_unit_code ?? plan.row.price_unit, assembly.unit),
      }));
      // The submitted cells are evidence for a proposal, never an approved catalogue price.
      if (plan.price_action === "add" || plan.price_action === "per_lot" || plan.row.currency !== "EUR") plan.price_action = "review";
    }
    supplier.proposed.push(...supplier.new.filter((plan) => plan.assembly_matches?.length));
    supplier.new = supplier.new.filter((plan) => !plan.assembly_matches?.length);
  }
  return preview;
}
