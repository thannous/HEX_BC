"use client";

import { useId, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";

import {
  type EstimateItem,
  type ItemPatch,
  type SpreadsheetCell,
  type SpreadsheetNavigationResult,
  formatNumberDisplay,
  toCellClassName,
  toCellKeyDownHandler,
} from "@/components/estimates/components/estimate-editor-row/shared";
import { useUiLanguage } from "@/components/i18n/ui-copy";
import { describedByIds, InvalidDraftReason } from "@/components/ui/invalid-draft-reason";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent } from "@/components/ui/tooltip";
import { useEstimateV3AmountsUnavailable, useEstimateV3Line, useEstimateV3SaleCoefficientFo } from "@/components/estimates/v3/V3LineCells";
import type { SpreadsheetCellProps, SpreadsheetEditorProps } from "@/hooks/useSpreadsheetNavigation";
import { readImposedPuGap } from "@/lib/estimate-quality";
import { resolveEstimateLineNature } from "@/lib/estimates/line-nature";
import { useCellFormula } from "../context/EstimateFormulas";
import { isFormula, parsePurchasePriceCents } from "@/lib/estimates/purchase-price-input";
import { MAX_CENTS, type SupportedEstimateCurrency } from "@/lib/money";
import { parseAmountCents } from "@/lib/numeric-input/parsers";

type PatchItem = (itemId: string, patch: ItemPatch, options?: { persist?: boolean }) => void;

const MONEY = { minDecimals: 2, maxDecimals: 2 } as const;
const PERCENT = new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1, signDisplay: "always" });

const euros = (cents: number) => `${formatNumberDisplay(cents / 100, MONEY)} €`;
const priceText = (cents: number | null) => (cents === null ? "" : formatNumberDisplay(cents / 100, MONEY));
const factorText = (value: number) => formatNumberDisplay(value, { minDecimals: 2, maxDecimals: 6 });

/** Un PU saisi : centimes entiers > 0 ; 0, un signe négatif ou plus de deux décimales sont refusés. */
function parseImposedPuCents(raw: string, currency: SupportedEstimateCurrency): number | null {
  const cents = isFormula(raw) ? parsePurchasePriceCents(raw, currency) : parseAmountCents(raw);
  return cents === null || cents <= 0 || cents > MAX_CENTS ? null : cents;
}

const fill = (template: string, values: Readonly<Record<string, string>>) =>
  template.replace(/\{(\w+)\}/gu, (token, key: string) => (Object.hasOwn(values, key) ? values[key] : token));

/**
 * Textes du PU imposé dans la langue de l'interface : chaque phrase est une clé du catalogue, ses montants et son
 * pourcentage des champs `{…}` mis en forme comme aujourd'hui.
 */
function useImposedPuCopy() {
  const { text: uiText } = useUiLanguage();
  return {
    untitled: uiText("sans titre"),
    refusal: (raw: string) => fill(
      uiText("PU HT : « {draft} » n'est pas un PU accepté (un montant de plus de 0, au centime). Le PU de la ligne est gardé."),
      { draft: raw.trim() }),
    /** « PU imposé » et l'écart avec le PU calculé, tels que les lecteurs d'écran les lisent avec le champ. */
    description: (imposed: number | null, line: ReturnType<typeof useEstimateV3Line>) => {
      if (imposed === null) return null;
      const gap = readImposedPuGap(line);
      if (!gap) return uiText("PU imposé.");
      const values = { computed: euros(gap.computedCents), gap: euros(gap.gapCents) };
      return gap.gapRatio === null
        ? fill(uiText("PU imposé. PU calculé {computed}, écart {gap}."), values)
        : fill(uiText("PU imposé. PU calculé {computed}, écart {gap} ({ratio})."), { ...values, ratio: PERCENT.format(gap.gapRatio) });
    },
    clearHint: uiText("Videz le champ pour revenir au PU calculé."),
    computedHint: uiText("PU calculé par les coûts et les coefficients. Saisissez un PU pour l’imposer."),
    supplyHint: (item: EstimateItem, sale: string | null, readOnly: boolean) => {
      const nature = resolveEstimateLineNature(item);
      const provision = item.fo_provision ?? 1;
      const kFo = item.k_fo ?? 1;
      if ((nature !== "supply_only" && nature !== "supply_and_labor") ||
          !sale?.trim() || ![provision, kFo, Number(sale)].every(Number.isFinite)) return null;
      const formula = fill(
        provision === 1
          ? uiText("Part fourniture · Achat HT × K FO {kFo} × vente {sale}.")
          : uiText("Part fourniture · Achat HT × provision {provision} × K FO {kFo} × vente {sale}."),
        { provision: factorText(provision), kFo: factorText(kFo), sale: factorText(Number(sale)) },
      );
      return [
        formula,
        nature === "supply_only" && uiText("Pose à confirmer. Si elle est prévue, choisissez « Fournitures + pose »."),
        !readOnly && uiText("Saisissez un PU pour l’imposer."),
      ].filter(Boolean).join(" ");
    },
    cellLabel: (title: string) => fill(uiText("Prix de vente unitaire HT pour {title}"), { title }),
    gapLabel: (title: string) => fill(uiText("Écart avec le PU calculé pour {title}"), { title }),
    fieldLabel: (title: string) => fill(uiText("PU de vente imposé HT pour {title}"), { title }),
    computedPlaceholder: (cents: number | null) =>
      cents === null ? uiText("PU calculé") : fill(uiText("Calculé : {amount}"), { amount: euros(cents) }),
  };
}

/**
 * Brouillon d'un PU imposé. Rien n'est écrit sans saisie, ni après Échap, ni quand le champ revient à la valeur qu'il
 * avait à l'entrée (même si le PU stocké a changé entre-temps) ; un brouillon refusé revient à la valeur stockée et
 * sa raison est annoncée.
 */
function useImposedPuDraft(item: EstimateItem, shown: string, commit: (cents: number | null, byFormula: boolean) => void) {
  const formula = useCellFormula({ item, field: "imposed_pu_ht_cents" });
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const atFocus = useRef<string | null>(null);
  const edited = useRef(false);
  const escaped = useRef(false);
  const invalid = draft !== null && draft.trim() !== "" && parseImposedPuCents(draft, formula.currency) === null;
  return {
    source: formula.source,
    value: draft ?? shown,
    hasDraft: draft !== null,
    invalid,
    refused,
    onFocus: (event: FocusEvent<HTMLInputElement>) => {
      atFocus.current = formula.source ?? shown;
      if (formula.source) {
        // The grid snapshots the original text on focus, before the first keystroke.
        event.currentTarget.value = formula.source;
        setDraft(formula.source);
      }
      edited.current = false;
      escaped.current = false;
    },
    onChange: (value: string) => {
      edited.current = true;
      setDraft(value);
      setRefused(null);
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Escape") return;
      escaped.current = true;
      setDraft(null);
      setRefused(null);
    },
    onBlur: (raw: string) => {
      const start = atFocus.current;
      atFocus.current = null;
      setDraft(null);
      if (escaped.current || !edited.current || raw === start) {
        escaped.current = false;
        return;
      }
      if (raw.trim() === "") {
        formula.remember("");
        commit(null, false);
        return;
      }
      const cents = parseImposedPuCents(raw, formula.currency);
      if (cents === null) {
        setRefused(raw);
        return;
      }
      formula.remember(raw);
      commit(cents, isFormula(raw));
    },
  };
}

/**
 * Cellule « PU HT » d'une ligne v3 (PU imposé, décision du 08/12/2026) : elle montre le PU de la ligne et l'impose à la
 * saisie (`imposed_pu_ht_cents`) ; la vider revient au PU calculé. Avec un PU imposé, la cellule dit le PU calculé et
 * l'écart (montant et %) ; les coûts, eux, restent ceux des saisies.
 */
export function V3PuCell({
  cell,
  cellProps,
  editorProps,
  navigation,
  item,
  showSupplyFactors = false,
  isReadOnly,
  onPatchItem,
}: {
  cell: SpreadsheetCell;
  cellProps: SpreadsheetCellProps;
  editorProps: SpreadsheetEditorProps<HTMLInputElement>;
  navigation: SpreadsheetNavigationResult;
  item: EstimateItem;
  showSupplyFactors?: boolean;
  isReadOnly: boolean;
  onPatchItem: PatchItem;
}) {
  const line = useEstimateV3Line(item.id);
  const amountsUnavailable = useEstimateV3AmountsUnavailable();
  const saleCoefficientFo = useEstimateV3SaleCoefficientFo();
  const [hintAnchor, setHintAnchor] = useState<HTMLInputElement | null>(null);
  const gap = readImposedPuGap(line);
  const imposed = item.imposed_pu_ht_cents ?? null;
  const priced = (item.pricing_status ?? "priced") === "priced";
  const copy = useImposedPuCopy();
  const label = item.title || copy.untitled;
  const ids = useId();
  const factorsId = `${ids}-factors`;
  const describedId = `${ids}-imposed`;
  const refusedId = `${ids}-refused`;
  const description = copy.description(imposed, line);
  const draft = useImposedPuDraft(item, priceText(item.pu_ht_cents), (cents, byFormula) => {
    if (cents === null) {
      if (imposed !== null) onPatchItem(item.id, { imposed_pu_ht_cents: null }, { persist: true });
      return;
    }
    // A deliberate formula fixes the PU even if its result happens to match today's computed price.
    if (cents === imposed || (!byFormula && imposed === null && cents === item.pu_ht_cents)) return;
    onPatchItem(item.id, { imposed_pu_ht_cents: cents }, { persist: true });
  });
  // Reprendre les facteurs de l’aperçu uniquement quand il correspond au PU affiché.
  const supplyHint = showSupplyFactors && !draft.hasDraft && draft.refused === null &&
    priced && imposed === null && (item.unit_price_ht_cents ?? 0) > 0 &&
    line?.computed_pu_ht_cents != null && !line.pu_imposed && line.computed_pu_ht_cents === item.pu_ht_cents
    ? copy.supplyHint(item, saleCoefficientFo, isReadOnly)
    : null;
  const title = imposed !== null
    ? [draft.source, description, copy.clearHint].filter(Boolean).join("\n")
    : supplyHint ?? copy.computedHint;

  const input = (
    // A cell of the estimate spreadsheet: its `.estimate-input` field, driven by the grid's editor props, like the unit
    // (V3UnitCell) and number (DecimalDraftInput) cells of the same row.
    // eslint-disable-next-line mergeone/no-raw-primitive -- the spreadsheet's own cell field, not a form field
    <input
      className="estimate-input estimate-input--compact-number"
      ref={editorProps.ref}
      tabIndex={editorProps.tabIndex}
      type="text"
      inputMode="text"
      data-formula-input=""
      data-estimate-formula={draft.source && !draft.invalid ? "" : undefined}
      value={amountsUnavailable && priced ? "-" : draft.value}
      aria-label={copy.cellLabel(label)}
      aria-invalid={priced && (draft.invalid || draft.refused !== null) || undefined}
      aria-describedby={describedByIds(
        description && describedId,
        draft.refused !== null && refusedId,
        hintAnchor && supplyHint && factorsId,
      )}
      title={draft.invalid ? copy.refusal(draft.value) : hintAnchor && supplyHint ? undefined : title}
      onFocus={(event) => {
        if (supplyHint) setHintAnchor(event.currentTarget);
        draft.onFocus(event);
        editorProps.onFocus(event);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") setHintAnchor(null);
        draft.onKeyDown(event);
        editorProps.onKeyDown(event);
      }}
      onChange={(event) => {
        setHintAnchor(null);
        draft.onChange(event.currentTarget.value);
      }}
      onBlur={(event) => {
        setHintAnchor(null);
        editorProps.onBlur(event);
        draft.onBlur(event.currentTarget.value);
      }}
      placeholder={priced ? "0,00" : ""}
      disabled={isReadOnly || !priced}
    />
  );

  return (
    <div
      {...cellProps}
      data-estimate-column="unit_price"
      data-pu-imposed={imposed !== null ? "true" : undefined}
      role="gridcell"
      onKeyDown={toCellKeyDownHandler(cellProps.onKeyDown)}
      className={toCellClassName(
        navigation,
        cell,
        `estimate-cell estimate-cell--pu-separator estimate-col--sale${imposed !== null ? " estimate-cell--pu-imposed" : ""}${
          gap?.belowCost ? " estimate-cell--margin-negative" : ""}`,
      )}
    >
      {imposed === null ? input : (
        <div className="estimate-hours-stack flex min-w-0 flex-col items-stretch">
          {input}
          <span className="estimate-hours-stack__sum flex items-baseline justify-end gap-1 text-micro text-muted-foreground"
            title={title} aria-hidden="true">
            <span>imposé</span>
            {gap?.gapRatio != null ? (
              <output aria-label={copy.gapLabel(label)} className="tabular-nums">
                {PERCENT.format(gap.gapRatio)}
              </output>
            ) : null}
          </span>
        </div>
      )}
      {description ? <span id={describedId} className="sr-only">{description}</span> : null}
      {hintAnchor && supplyHint ? (
        <Tooltip open onOpenChange={(open) => { if (!open) setHintAnchor(null); }}>
          <TooltipContent id={factorsId} anchor={hintAnchor}>{supplyHint}</TooltipContent>
        </Tooltip>
      ) : null}
      {draft.refused !== null ? (
        <InvalidDraftReason id={refusedId} refusedDraft={draft.refused}>{copy.refusal(draft.refused)}</InvalidDraftReason>
      ) : null}
    </div>
  );
}

/**
 * PU imposé d'une ligne v3 hors de la grille (éditeur mobile) : vide = PU calculé ; avec un PU imposé, le PU calculé et
 * l'écart se lisent sous le champ et avec lui. Même règle que la cellule « PU HT ».
 */
export function V3ImposedPuField({
  item,
  className,
  isReadOnly,
  onPatchItem,
}: {
  item: EstimateItem;
  className?: string;
  isReadOnly: boolean;
  onPatchItem: PatchItem;
}) {
  const copy = useImposedPuCopy();
  const line = useEstimateV3Line(item.id);
  const amountsUnavailable = useEstimateV3AmountsUnavailable();
  const imposed = item.imposed_pu_ht_cents ?? null;
  const priced = (item.pricing_status ?? "priced") === "priced";
  const ids = useId();
  const describedId = `${ids}-imposed`;
  const refusedId = `${ids}-refused`;
  const description = copy.description(imposed, line);
  const draft = useImposedPuDraft(item, priceText(imposed), (cents, byFormula) => {
    if (cents === imposed || (!byFormula && imposed === null && cents === item.pu_ht_cents)) return;
    onPatchItem(item.id, { imposed_pu_ht_cents: cents }, { persist: true });
  });
  return (
    <>
      <Input
        className={className}
        type="text"
        inputMode="text"
        data-formula-input=""
        data-estimate-formula={draft.source && !draft.invalid ? "" : undefined}
        title={draft.invalid ? copy.refusal(draft.value) : draft.source ?? undefined}
        value={amountsUnavailable && priced ? "-" : draft.value}
        aria-label={copy.fieldLabel(item.title || copy.untitled)}
        aria-invalid={priced && (draft.invalid || draft.refused !== null) || undefined}
        aria-describedby={describedByIds(description && describedId, priced && draft.refused !== null && refusedId)}
        placeholder={copy.computedPlaceholder(line?.computed_pu_ht_cents ?? null)}
        onFocus={draft.onFocus}
        onKeyDown={draft.onKeyDown}
        onChange={(event) => draft.onChange(event.currentTarget.value)}
        onBlur={(event) => draft.onBlur(event.currentTarget.value)}
        disabled={isReadOnly || !priced}
      />
      {description ? <span id={describedId} className="mt-1 block text-xs text-slate-500">{description}</span> : null}
      {priced && draft.refused !== null ? (
        <span id={refusedId} role="alert" className="mt-1 block break-words text-sm text-destructive">
          {copy.refusal(draft.refused)}
        </span>
      ) : null}
    </>
  );
}
