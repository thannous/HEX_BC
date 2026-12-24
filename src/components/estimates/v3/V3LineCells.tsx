"use client";

import {
  createContext,
  useContext,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { isV3TaxRateAllowed } from "@/lib/estimates/v3-tax-policy";
import { DecimalDraftInput } from "@/components/estimates/components/estimate-editor-row/DecimalDraftInput";
import {
  type EstimateItem,
  type ItemPatch,
  type SpreadsheetCell,
  type SpreadsheetNavigationResult,
  formatNumberDisplay,
  toCellClassName,
  toCellKeyDownHandler,
} from "@/components/estimates/components/estimate-editor-row/shared";
import type { SpreadsheetCellProps, SpreadsheetEditorProps } from "@/hooks/useSpreadsheetNavigation";
import type { EstimateV3ShownLine } from "@/lib/estimates/v3-frozen-amounts";
import {
  ESTIMATE_V3_PRICING_STATUS_OPTIONS,
  formatEstimateV3TaxRate,
  formatEstimateV3UnitLabel,
  isEstimateV3PricingStatus,
  resolveEstimateV3TaxRateOptions,
  resolveEstimateV3UnitInput,
  type EstimateV3GridModel,
} from "@/lib/estimates/v3-editor";
import { parseHoursPerUnit } from "@/lib/numeric-input/parsers";
import {
  asksStatusReason,
  isExcludedAfterNotPriced,
  readEstimateStatusReason,
  requiresStatusReason,
  type EstimateStatusReason,
} from "@/lib/estimates/status-reason";
import { V3StatusReasonDialog } from "@/components/estimates/v3/V3StatusReasonDialog";
import { V3OfferProvisionalQuantityDialog } from "@/components/estimates/v3/V3OfferProvisionalQuantityDialog";
import { V3OfferReserveDialog } from "@/components/estimates/v3/V3OfferReserveDialog";
import { readImportedReserveMark, readOfferProvisionalQuantity, readOfferReserve } from "@/lib/estimates/offer-choice";
import { readTakeoffProvision } from "@/lib/estimates/takeoff-provision";
import { MEASUREMENT_UNITS } from "@/lib/units/normalize";

/**
 * Lot 2, sous-lot 2.6 - cellules v3 de la grille (conception D4, D8, D9 ; contrat d'écran §9.4.2 de
 * docs/testing/estimate-engine-v3-2.6.md). `LineRow`, `StandardMoCells` et `EstimateEditorRow`
 * délèguent ici quand l'éditeur est ouvert sur une v3 (contexte fourni par `EstimateEditorPage`) ;
 * sans contexte (v1), rien ne change. Aucun montant n'est calculé : PU, PT et heures totales
 * viennent de l'aperçu du moteur pur ; les cellules n'écrivent que des saisies (`unit_code`,
 * `pricing_status`, `h_mo_per_unit`, `tax_rate_bp`), jamais `h_mo` ni une projection.
 */

type V3LineStateConfig = {
  allowedTaxRatesBp: readonly number[];
  canDeclareOfferReserve: boolean;
};

const EMPTY_TAX_RATES: readonly number[] = [];
const EMPTY_LINE_STATE_CONFIG: V3LineStateConfig = {
  allowedTaxRatesBp: EMPTY_TAX_RATES,
  canDeclareOfferReserve: false,
};

function areNumberArraysEqual(left: readonly number[], right: readonly number[]) {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function areV3LineResultsEqual(
  left: EstimateV3ShownLine | undefined,
  right: EstimateV3ShownLine
): boolean {
  if (!left) return false;
  if (left === right) return true;
  return (
    left.id === right.id &&
    left.pu_ht_cents === right.pu_ht_cents &&
    left.gross_ht_cents === right.gross_ht_cents &&
    left.gross_fo_ht_cents === right.gross_fo_ht_cents &&
    left.gross_mo_ht_cents === right.gross_mo_ht_cents &&
    left.cost_ht_cents === right.cost_ht_cents &&
    left.reduction_cents === right.reduction_cents &&
    left.line_total_ht_cents === right.line_total_ht_cents &&
    left.snapshot_fo_ht_cents === right.snapshot_fo_ht_cents &&
    left.snapshot_mo_ht_cents === right.snapshot_mo_ht_cents &&
    left.snapshot_mo_atelier_ht_cents === right.snapshot_mo_atelier_ht_cents &&
    left.snapshot_mo_chantier_ht_cents === right.snapshot_mo_chantier_ht_cents &&
    left.line_tax_cents === right.line_tax_cents &&
    left.line_total_ttc_cents === right.line_total_ttc_cents &&
    left.h_mo === right.h_mo &&
    left.h_mo_atelier === right.h_mo_atelier &&
    left.h_mo_chantier === right.h_mo_chantier &&
    left.pricing_status === right.pricing_status &&
    left.tax_rate_bp === right.tax_rate_bp &&
    left.labor_split === right.labor_split &&
    left.computed_pu_ht_cents === right.computed_pu_ht_cents &&
    left.pu_imposed === right.pu_imposed
  );
}

type EstimateV3GridStore = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => EstimateV3GridModel | null;
  getIsActive: () => boolean;
  getLine: (itemId: string) => EstimateV3ShownLine | null;
  getSaleCoefficientFo: () => string | null;
  getLineStateConfig: () => V3LineStateConfig;
  setSnapshot: (next: EstimateV3GridModel | null) => void;
  notify: () => void;
};

function createEstimateV3GridStore(initialValue: EstimateV3GridModel | null): EstimateV3GridStore {
  let snapshot: EstimateV3GridModel | null = null;
  let stableLines = new Map<string, EstimateV3ShownLine>();
  let lineStateConfig: V3LineStateConfig = EMPTY_LINE_STATE_CONFIG;
  const listeners = new Set<() => void>();

  const setSnapshot = (next: EstimateV3GridModel | null) => {
    if (next === snapshot) return;
    snapshot = next;
    if (!next) {
      stableLines = new Map();
      lineStateConfig = EMPTY_LINE_STATE_CONFIG;
      return;
    }

    const nextStableLines = new Map<string, EstimateV3ShownLine>();
    next.lines.forEach((line, key) => {
      const normalizedKey = key.toLowerCase();
      const previous = stableLines.get(normalizedKey);
      nextStableLines.set(normalizedKey, areV3LineResultsEqual(previous, line) ? previous! : line);
    });
    stableLines = nextStableLines;

    const nextCanDeclare = Boolean(next.offerReserve?.canDeclare);
    if (
      lineStateConfig.canDeclareOfferReserve !== nextCanDeclare ||
      !areNumberArraysEqual(lineStateConfig.allowedTaxRatesBp, next.allowedTaxRatesBp)
    ) {
      lineStateConfig = {
        allowedTaxRatesBp: next.allowedTaxRatesBp,
        canDeclareOfferReserve: nextCanDeclare,
      };
    }
  };

  setSnapshot(initialValue);

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    getIsActive: () => snapshot !== null,
    getLine: (itemId) => stableLines.get(itemId.toLowerCase()) ?? null,
    getSaleCoefficientFo: () => snapshot?.saleCoefficientFo ?? null,
    getLineStateConfig: () => lineStateConfig,
    setSnapshot,
    notify: () => {
      listeners.forEach((listener) => listener());
    },
  };
}

const EstimateV3GridStoreContext = createContext<EstimateV3GridStore | null>(null);
const UNIT_OPTIONS_ID = "estimate-v3-unit-options";

/**
 * TI-682, lot C : demande du motif interne d'une ligne. La fenêtre vit au niveau de la grille, pas dans la ligne : en
 * grille compacte, le statut se choisit dans le menu « Details de la ligne », qui se ferme (et se démonte) dès que la
 * fenêtre prend le focus.
 */
type StatusReasonRequest = {
  title: string;
  statusLabel: string;
  reason: unknown;
  isReadOnly: boolean;
  save: (reason: EstimateStatusReason) => void;
};
const StatusReasonRequestContext = createContext<((request: StatusReasonRequest) => void) | null>(null);

/**
 * TI-682, lot C, PR 4 : la réserve écrite d'une ligne, ouverte au niveau de la grille pour la même raison. PR 5 : la
 * quantité provisionnelle d'une ligne chiffrée sur hypothèse, avec ce qu'il faut pour écrire sa phrase.
 */
type OfferReserveRequest = {
  kind: "reserve" | "provisional_quantity";
  itemId: string;
  title: string;
  choice: unknown;
  canDeclare: boolean;
  quantity?: number | string | null;
  unit_code?: string | null;
};
const OfferReserveRequestContext = createContext<((request: OfferReserveRequest) => void) | null>(null);

export function EstimateV3GridProvider({ value, children }: { value: EstimateV3GridModel | null; children: ReactNode }) {
  const [store] = useState(() => createEstimateV3GridStore(value));
  const notifiedValueRef = useRef<EstimateV3GridModel | null>(value);
  if (store.getSnapshot() !== value) {
    store.setSnapshot(value);
  }
  useLayoutEffect(() => {
    if (notifiedValueRef.current !== value) {
      notifiedValueRef.current = value;
      store.notify();
    }
  }, [store, value]);

  const [statusReasonRequest, setStatusReasonRequest] = useState<StatusReasonRequest | null>(null);
  const [offerReserveRequest, setOfferReserveRequest] = useState<OfferReserveRequest | null>(null);
  const saveOfferReserve = value?.offerReserve?.save;
  const suggestEstablishedOn = value?.offerReserve?.suggestEstablishedOn;
  return (
    <EstimateV3GridStoreContext.Provider value={store}>
      <OfferReserveRequestContext.Provider value={setOfferReserveRequest}>
      <StatusReasonRequestContext.Provider value={setStatusReasonRequest}>
        {children}
        {value ? (
          <>
            <datalist id={UNIT_OPTIONS_ID}>
              {MEASUREMENT_UNITS.filter((unit) => unit.active).map((unit) => (
                <option key={unit.code} value={formatEstimateV3UnitLabel(unit.code)} />
              ))}
            </datalist>
            <V3StatusReasonDialog
              line={statusReasonRequest}
              isReadOnly={statusReasonRequest?.isReadOnly ?? true}
              onClose={() => setStatusReasonRequest(null)}
              onSave={(reason) => {
                statusReasonRequest?.save(reason);
                setStatusReasonRequest(null);
              }}
            />
            <V3OfferReserveDialog
              line={offerReserveRequest?.kind === "reserve" ? offerReserveRequest : null}
              canDeclare={Boolean(offerReserveRequest?.canDeclare && saveOfferReserve)}
              onClose={() => setOfferReserveRequest(null)}
              onSave={async (choice) => {
                if (!offerReserveRequest || !saveOfferReserve) return;
                await saveOfferReserve(offerReserveRequest.itemId, choice);
                setOfferReserveRequest(null);
              }}
            />
            <V3OfferProvisionalQuantityDialog
              line={offerReserveRequest?.kind === "provisional_quantity" ? offerReserveRequest : null}
              canDeclare={Boolean(offerReserveRequest?.canDeclare && saveOfferReserve)}
              suggestEstablishedOn={offerReserveRequest && suggestEstablishedOn
                ? () => suggestEstablishedOn(offerReserveRequest.itemId) : undefined}
              onClose={() => setOfferReserveRequest(null)}
              onSave={async (choice) => {
                if (!offerReserveRequest || !saveOfferReserve) return;
                await saveOfferReserve(offerReserveRequest.itemId, choice);
                setOfferReserveRequest(null);
              }}
            />
          </>
        ) : null}
      </StatusReasonRequestContext.Provider>
      </OfferReserveRequestContext.Provider>
    </EstimateV3GridStoreContext.Provider>
  );
}

function useEstimateV3StoreSelector<T>(
  selector: (store: EstimateV3GridStore) => T,
  fallback: T
): T {
  const store = useContext(EstimateV3GridStoreContext);
  const value = store ? selector(store) : fallback;
  const [, forceRender] = useReducer((count: number) => count + 1, 0);
  const renderedValueRef = useRef(value);
  const selectorRef = useRef(selector);

  useLayoutEffect(() => {
    renderedValueRef.current = value;
    selectorRef.current = selector;
  });

  useLayoutEffect(() => {
    if (!store) return;
    const checkForUpdates = () => {
      const nextValue = selectorRef.current(store);
      if (!Object.is(renderedValueRef.current, nextValue)) {
        renderedValueRef.current = nextValue;
        forceRender();
      }
    };
    checkForUpdates();
    return store.subscribe(checkForUpdates);
  }, [store]);

  return value;
}

const selectV3Snapshot = (store: EstimateV3GridStore) => store.getSnapshot();
const selectV3IsActive = (store: EstimateV3GridStore) => store.getIsActive();
const selectV3IsFrozen = (store: EstimateV3GridStore) => store.getSnapshot()?.isFrozen === true;
const selectV3AmountsUnavailable = (store: EstimateV3GridStore) => store.getSnapshot()?.amountsUnavailable === true;
const selectReverseCharge = (store: EstimateV3GridStore) => store.getSnapshot()?.reverseCharge === true;
const selectV3SaleCoefficientFo = (store: EstimateV3GridStore) => store.getSaleCoefficientFo();
const selectV3LineStateConfig = (store: EstimateV3GridStore) => store.getLineStateConfig();

/** Modèle v3 de la grille, ou nul pour une v1 (cellules historiques). */
export function useEstimateV3Grid(): EstimateV3GridModel | null {
  return useEstimateV3StoreSelector(selectV3Snapshot, null);
}

/** Vrai quand la grille est sur une version moteur 3, sans souscrire aux recalculs de lignes. */
export function useEstimateV3IsActive(): boolean {
  return useEstimateV3StoreSelector(selectV3IsActive, false);
}

/** Vrai quand la grille montre les montants figés d'une version émise. */
export function useEstimateV3IsFrozen(): boolean {
  return useEstimateV3StoreSelector(selectV3IsFrozen, false);
}

/** Vrai sur une version émise dont les montants figés n'ont pas pu être lus : ses montants s'affichent « - ». */
export function useEstimateV3AmountsUnavailable(): boolean {
  return useEstimateV3StoreSelector(selectV3AmountsUnavailable, false);
}

export function useEstimateV3ReverseCharge(): boolean {
  return useEstimateV3StoreSelector(selectReverseCharge, false);
}

/** Coefficient de vente FO de l'aperçu v3 courant, sans souscrire aux autres lignes. */
export function useEstimateV3SaleCoefficientFo(): string | null {
  return useEstimateV3StoreSelector(selectV3SaleCoefficientFo, null);
}

function useEstimateV3LineStateConfig(): V3LineStateConfig {
  return useEstimateV3StoreSelector(selectV3LineStateConfig, EMPTY_LINE_STATE_CONFIG);
}

/** Ligne calculée par le moteur pour un élément de la grille, ou nulle (référence stable si inchangée). */
export function useEstimateV3Line(itemId: string): EstimateV3ShownLine | null {
  return useEstimateV3StoreSelector((store) => store.getLine(itemId), null);
}

type PatchItem = (itemId: string, patch: ItemPatch, options?: { persist?: boolean }) => void;

function lineLabel(item: Pick<EstimateItem, "title">) {
  return item.title || "sans titre";
}

/**
 * Cellule « U » (référentiel, D9) : un alias unique validé à la sortie du champ (« ML » → ml),
 * affiché « ml — mètre linéaire ». Une saisie inconnue reste visible, refusée par son message
 * (cellule signalée, `aria-invalid`, message dans l'infobulle et pour les lecteurs d'écran), sans
 * écriture ; la cellule se quitte (revue de 2.6, F26-10 : `reportValidity()` y ramenait le focus et
 * Tab ne sortait plus de la cellule). Vider le champ retire l'unité (brouillon incomplet admis).
 */
export function V3UnitCell({
  cell,
  cellProps,
  editorProps,
  navigation,
  item,
  isReadOnly,
  onPatchItem,
}: {
  cell: SpreadsheetCell;
  cellProps: SpreadsheetCellProps;
  editorProps: SpreadsheetEditorProps<HTMLInputElement>;
  navigation: SpreadsheetNavigationResult;
  item: EstimateItem;
  isReadOnly: boolean;
  onPatchItem: PatchItem;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const displayed = formatEstimateV3UnitLabel(item.unit_code);
  const value = draft ?? displayed;
  const errorId = `${cell.rowId}-v3-unit-error`;
  // Au repos la colonne étroite montre le code (« ml ») ; le champ garde le libellé complet,
  // lu par les lecteurs d'écran et affiché dès qu'il a le focus.
  const showsUnitCode = draft === null && !error && Boolean(item.unit_code);

  return (
    <div
      {...cellProps}
      data-estimate-column="unit"
      role="gridcell"
      onKeyDown={toCellKeyDownHandler(cellProps.onKeyDown)}
      className={toCellClassName(
        navigation,
        cell,
        `estimate-cell${!value.trim() || error ? " estimate-cell--required-empty" : ""}${
          showsUnitCode ? " estimate-cell--unit-coded" : ""
        }`,
      )}
    >
      <input
        className="estimate-input"
        ref={editorProps.ref}
        tabIndex={editorProps.tabIndex}
        list={UNIT_OPTIONS_ID}
        value={value}
        title={error ?? (displayed || undefined)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onFocus={editorProps.onFocus}
        onKeyDown={editorProps.onKeyDown}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
          event.currentTarget.setCustomValidity("");
        }}
        onBlur={(event) => {
          editorProps.onBlur(event);
          // La valeur du champ fait foi : Échap la restaure juste avant de quitter la cellule,
          // avant que le brouillon React ne soit rendu.
          const raw = event.currentTarget.value;
          if (draft === null && raw === displayed) return;
          if (raw === displayed) {
            setDraft(null);
            setError(null);
            event.currentTarget.setCustomValidity("");
            return;
          }
          const resolution = resolveEstimateV3UnitInput(raw, item.unit_code);
          if (resolution.kind === "invalid") {
            setError(resolution.message);
            event.currentTarget.setCustomValidity(resolution.message);
            return;
          }
          setDraft(null);
          if (resolution.kind === "unit" && resolution.unitCode !== (item.unit_code ?? null)) {
            onPatchItem(item.id, { unit_code: resolution.unitCode }, { persist: true });
          }
        }}
        placeholder="Obligatoire"
        aria-label={`Unité pour ${lineLabel(item)}`}
        disabled={isReadOnly}
      />
      {showsUnitCode ? (
        <span className="estimate-unit-code" aria-hidden="true">
          {item.unit_code}
        </span>
      ) : null}
      {error ? <span id={errorId} className="sr-only">{error}</span> : null}
    </div>
  );
}

/**
 * Lot 2, sous-lot 2.6b (A13, D-c) : unité d'une ligne v3 hors de la grille (éditeur mobile). Même règle que la
 * cellule « U » : un alias du référentiel résolu à la sortie du champ et écrit dans `unit_code`, une saisie inconnue
 * refusée par son message, visible, sans écriture ; jamais `description`.
 */
export function V3UnitField({
  item,
  className,
  isReadOnly,
  onPatchItem,
}: {
  item: EstimateItem;
  className: string;
  isReadOnly: boolean;
  onPatchItem: PatchItem;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const value = draft ?? formatEstimateV3UnitLabel(item.unit_code);
  const errorId = `${item.id}-v3-unit-field-error`;
  return (
    <>
      <input
        className={className}
        list={UNIT_OPTIONS_ID}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => {
          event.currentTarget.setCustomValidity("");
          setDraft(event.target.value);
          setError(null);
        }}
        onBlur={(event) => {
          if (draft === null) return;
          const resolution = resolveEstimateV3UnitInput(draft, item.unit_code);
          if (resolution.kind === "invalid") {
            // The sheet can close in this same event, before React renders the error.
            event.currentTarget.setCustomValidity(resolution.message);
            setError(resolution.message);
            return;
          }
          setDraft(null);
          if (resolution.kind === "unit" && resolution.unitCode !== (item.unit_code ?? null)) {
            onPatchItem(item.id, { unit_code: resolution.unitCode }, { persist: true });
          }
        }}
        placeholder="Obligatoire"
        aria-label={`Unité pour ${lineLabel(item)}`}
        disabled={isReadOnly}
      />
      {error ? <span id={errorId} role="alert" className="mt-1 block text-xs text-danger">{error}</span> : null}
    </>
  );
}

const HOURS_FORMAT = { minDecimals: 0, maxDecimals: 3 } as const;

/**
 * Heures totales affichées d'une ligne v3, telles que le moteur les dérive (Q × h/u), sinon celles de la ligne relue ;
 * « - » comme ses montants quand ceux d'une version émise n'ont pas pu être lus.
 */
export function useEstimateV3TotalHoursText(item: Pick<EstimateItem, "id" | "h_mo">): string {
  const line = useEstimateV3Line(item.id);
  const amountsUnavailable = useEstimateV3AmountsUnavailable();
  return amountsUnavailable ? "-" : formatNumberDisplay(Number((line ? line.h_mo : item.h_mo) ?? 0), HOURS_FORMAT);
}

/**
 * Contenu de la cellule « h MO » d'une v3 : heures **par unité** saisies (D4, 4 décimales,
 * `h_mo_per_unit`) et, en lecture seule, les heures totales de la ligne Q × h/u telles que le
 * moteur les dérive. La cellule n'écrit jamais `h_mo`.
 */
export function V3LaborHoursCellContent({
  item,
  editorProps,
  isReadOnly,
  onPatchItem,
}: {
  item: EstimateItem;
  editorProps: SpreadsheetEditorProps<HTMLInputElement>;
  isReadOnly: boolean;
  onPatchItem: PatchItem;
}) {
  const totalHours = useEstimateV3TotalHoursText(item);
  return (
    <div className="estimate-hours-stack flex min-w-0 flex-col items-stretch">
      <DecimalDraftInput
        className="estimate-input estimate-input--compact-number"
        ref={editorProps.ref}
        tabIndex={editorProps.tabIndex}
        formulaCell={{ item, field: "h_mo_per_unit" }}
        value={item.h_mo_per_unit ?? null}
        emptyValue={0}
        parseValue={parseHoursPerUnit}
        aria-label={`Heures de main-d’œuvre par unité pour ${lineLabel(item)}`}
        title="Heures de main-d’œuvre par unité : la quantité les multiplie (h MO total = Qté × h MO / u)."
        onFocus={editorProps.onFocus}
        onKeyDown={editorProps.onKeyDown}
        onBlur={editorProps.onBlur}
        onValueCommit={(value) => onPatchItem(item.id, { h_mo_per_unit: value }, { persist: true })}
        placeholder="0"
        disabled={isReadOnly}
      />
      <span className="estimate-hours-stack__sum flex items-baseline justify-end gap-1 text-micro text-muted-foreground" title="Total d'heures de la ligne : Qté × h MO / u">
        <span aria-hidden="true">Σ</span>
        <output aria-label={`Heures de main-d’œuvre totales pour ${lineLabel(item)}`} className="tabular-nums">
          {totalHours}
        </output>
      </span>
    </div>
  );
}

/**
 * Statut de chiffrage (D9) et taux de TVA de ligne (D8) d'une v3, sous la désignation. Une ligne
 * non chiffrée garde ses saisies (Q, PR, h/u) ; le moteur l'exclut du HT et de la TVA.
 * TI-682, lot C : une ligne non chiffrée (ou qui l'a été) passée Inclus, Pour mémoire, Hors lot ou Sans objet demande
 * son motif interne. Le statut s'enregistre de toute façon ; seul l'envoi attend le motif.
 */
export function V3LineStateControls({
  hideTax = false,
  item,
  isReadOnly,
  onPatchItem,
}: {
  item: EstimateItem;
  isReadOnly: boolean;
  onPatchItem: PatchItem;
  hideTax?: boolean;
}) {
  const reverseCharge = useEstimateV3ReverseCharge();
  const status = isEstimateV3PricingStatus(item.pricing_status) ? item.pricing_status : "priced";
  const { allowedTaxRatesBp: allowedRates, canDeclareOfferReserve } = useEstimateV3LineStateConfig();
  // Always expose a blocking stored rate, even with the optional VAT column hidden.
  const needsTaxCorrection = status === "priced" && allowedRates.length > 0 && item.tax_rate_bp != null &&
    !isV3TaxRateAllowed(item.tax_rate_bp, allowedRates, reverseCharge);
  const options = reverseCharge && needsTaxCorrection && !allowedRates.includes(0) ? [0, ...allowedRates] : allowedRates;
  const taxRates = resolveEstimateV3TaxRateOptions(options, item.tax_rate_bp);
  const requestStatusReason = useContext(StatusReasonRequestContext);
  const labelOf = (value: string) => ESTIMATE_V3_PRICING_STATUS_OPTIONS.find((option) => option.value === value)?.label ?? value;
  const openReason = (nextStatus: string) => requestStatusReason?.({
    title: lineLabel(item), statusLabel: labelOf(nextStatus), reason: item.status_reason, isReadOnly,
    save: (reason) => onPatchItem(item.id, { status_reason: reason }, { persist: true }),
  });
  const showsReason = isExcludedAfterNotPriced(item);
  // A "priced" status means included in the offer. A zero total may simply reflect a zero quantity.
  const computed = useEstimateV3Line(item.id);
  const isFrozen = useEstimateV3IsFrozen();
  // An issued line whose labour split is unknown says nothing about its labour.
  const withoutSplit = isFrozen ? computed?.labor_split === false : !computed?.labor_split;
  const laborPending = status === "priced" && withoutSplit && !item.labor_role_id && (item.h_mo_per_unit ?? 0) > 0;
  const pricePending = status === "priced" && computed?.pu_ht_cents === 0 && !computed.pu_imposed;
  const missingReason = requiresStatusReason(item);
  // TI-682, lot C, PR 4 : réserve écrite d'une ligne « Non chiffrée » (déclarée par un administrateur, lue par tous).
  const requestOfferReserve = useContext(OfferReserveRequestContext);
  const canDeclareReserve = canDeclareOfferReserve && !isReadOnly;
  const reserve = readOfferReserve(item);
  // A « Réserve » read in the imported DPGF stays visible until the written reserve is declared.
  const importedReserve = readImportedReserveMark(item);
  const showsReserve = status === "not_priced" && (reserve !== null || canDeclareReserve);
  // PR 5 : une ligne chiffrée dont la quantité repose sur une hypothèse du métré peut annoncer une quantité provisionnelle.
  const provisional = readOfferProvisionalQuantity(item);
  const isHypothesis = readTakeoffProvision(item.source_metadata)?.kind === "hypothesis";
  const showsProvisional = status === "priced" && (provisional !== null || (isHypothesis && canDeclareReserve));
  return (
    <span className="inline-flex shrink-0 items-center gap-1" data-testid="estimate-v3-line-state">
      <select
        className="estimate-input h-6 w-auto py-0 text-xs"
        aria-label={`Statut de chiffrage pour ${lineLabel(item)}`}
        title={laborPending ? "Sélectionnez un type de main-d’œuvre pour chiffrer la pose." : pricePending ? "Ligne incluse dans l’offre · prix de vente à compléter" : "Classement dans l’offre"}
        value={status}
        disabled={isReadOnly}
        onChange={(event) => {
          const next = event.target.value;
          if (!isEstimateV3PricingStatus(next)) return;
          onPatchItem(item.id, { pricing_status: next }, { persist: true });
          // Asked once: a line moving between excluded statuses keeps the reason it already has.
          if (asksStatusReason(item, next) && readEstimateStatusReason(item.status_reason) === null) openReason(next);
        }}
      >
        {ESTIMATE_V3_PRICING_STATUS_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.value === "priced" && laborPending ? "Pose à chiffrer"
              : option.value === "priced" && pricePending ? "Prix à saisir" : option.label}
          </option>
        ))}
      </select>
      {showsReason ? (
        <button
          type="button"
          className={missingReason
            ? "shrink-0 whitespace-nowrap rounded-tag border border-warning-border bg-warning-subtle px-2 text-xs text-warning"
            : "shrink-0 whitespace-nowrap rounded-tag border border-border px-2 text-xs text-muted-foreground hover:text-foreground"}
          aria-label={`${missingReason ? "Motif interne à saisir" : "Motif interne"} pour ${lineLabel(item)}`}
          title={missingReason ? "Motif interne à saisir avant l'envoi (jamais transmis au client)" : "Motif interne (jamais transmis au client)"}
          onClick={() => openReason(status)}
        >
          {missingReason ? "Motif à saisir" : "Motif"}
        </button>
      ) : null}
      {showsReserve ? (
        <button
          type="button"
          className={reserve
            ? "shrink-0 whitespace-nowrap rounded-tag border border-info-border bg-info-subtle px-2 text-xs text-info"
            : "shrink-0 whitespace-nowrap rounded-tag border border-border px-2 text-xs text-muted-foreground hover:text-foreground"}
          aria-label={`${reserve ? "Réserve déclarée" : "Déclarer une réserve"} pour ${lineLabel(item)}`}
          title={reserve
            ? "Réserve écrite dans l'offre : la ligne part « Non chiffrée », les précisions le disent"
            : "Déclarer une réserve écrite : la ligne part « Non chiffrée » et l'offre le dit (administrateur)"}
          onClick={() => requestOfferReserve?.({ kind: "reserve", itemId: item.id, title: lineLabel(item),
            choice: item.offer_choice ?? null, canDeclare: canDeclareReserve })}
        >
          {reserve ? "Réservée" : "Réserve"}
        </button>
      ) : null}
      {importedReserve !== null ? (
        <span
          className="shrink-0 whitespace-nowrap rounded-tag border border-warning-border bg-warning-subtle px-2 text-xs text-warning"
          title={`Réserve indiquée dans le DPGF importé (« ${importedReserve} ») : la réserve écrite de l'offre reste à déclarer`}
          data-testid="estimate-v3-imported-reserve"
        >
          Réserve du fichier
        </span>
      ) : null}
      {showsProvisional ? (
        <button
          type="button"
          className={provisional
            ? "shrink-0 whitespace-nowrap rounded-tag border border-info-border bg-info-subtle px-2 text-xs text-info"
            : "shrink-0 whitespace-nowrap rounded-tag border border-border px-2 text-xs text-muted-foreground hover:text-foreground"}
          aria-label={`${provisional ? "Quantité provisionnelle déclarée" : "Déclarer une quantité provisionnelle"} pour ${lineLabel(item)}`}
          title={provisional
            ? "Quantité provisionnelle : la ligne part chiffrée, les précisions disent sur quoi sa quantité est établie"
            : "La quantité repose sur une hypothèse du métré : déclarer une quantité provisionnelle (administrateur)"}
          onClick={() => requestOfferReserve?.({ kind: "provisional_quantity", itemId: item.id, title: lineLabel(item),
            choice: item.offer_choice ?? null, canDeclare: canDeclareReserve, quantity: item.quantity, unit_code: item.unit_code })}
        >
          {provisional ? "Q. prov." : "Hypothèse"}
        </button>
      ) : null}
      {(!hideTax || needsTaxCorrection) && (reverseCharge && !needsTaxCorrection ? (
        <span className="whitespace-nowrap px-1 text-xs text-muted-foreground"
          title="Autoliquidation active sur le devis. Le taux initial de la ligne est conservé.">
          TVA 0 %
        </span>
      ) : (
        <select
          className="estimate-input h-6 w-auto py-0 text-xs"
          aria-label={`Taux de TVA pour ${lineLabel(item)}`}
          aria-invalid={needsTaxCorrection || undefined}
          title={needsTaxCorrection && reverseCharge
            ? "Rectifiez le taux enregistré. La TVA facturée reste nulle en autoliquidation." : undefined}
          value={item.tax_rate_bp === null ? "" : String(item.tax_rate_bp)}
          disabled={isReadOnly}
          onChange={(event) => {
            const rateBp = Number(event.target.value);
            if (!Number.isInteger(rateBp)) return;
            onPatchItem(item.id, { tax_rate_bp: rateBp }, { persist: true });
          }}
        >
          {item.tax_rate_bp === null ? <option value="">TVA</option> : null}
          {taxRates.map((rateBp) => {
            const retired = !options.includes(rateBp);
            return (
              <option key={rateBp} value={String(rateBp)} disabled={retired}>
                {`TVA ${formatEstimateV3TaxRate(rateBp)} %${retired && !isReadOnly ? " (retiré)" : ""}`}
              </option>
            );
          })}
        </select>
      ))}
    </span>
  );
}
