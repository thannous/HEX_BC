"use client";
import { effectiveKfoValue, KFO_HELP } from "@/lib/estimates/unified-kfo";
import { isFormula, parsePurchasePriceCents, PURCHASE_PRICE_ERROR } from "@/lib/estimates/purchase-price-input";
import { parseKfoDraft } from "@/lib/estimates/editor-values";

import { EstimateTypeCombobox } from "@/components/estimates/EstimateTypeCombobox";
import type { SupplyType } from "@/components/estimates/components/estimate-editor-row/shared";
import { resolveLaborRoleHourlyRate } from "@/lib/estimates/editor-items";

import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useKeyboardInset, useVisibleViewportHeight } from "@/hooks/useKeyboardInset";
import { EstimateSaveLabel } from "@/components/estimates/context/EstimateEditorContext";
import { mobileSale } from "./mobile-sale";
import { resolveEstimateV3MobileLineMeta } from "@/lib/estimates/v3-editor";
import { Modal } from "@/components/ui-legacy/Modal";
import { DecimalDraftInput } from "@/components/estimates/components/estimate-editor-row/DecimalDraftInput";
import { V3ImposedPuField } from "@/components/estimates/v3/V3PuCell";
import { UiText } from "@/components/i18n/ui-copy";
import {
  formatEstimateV3Hours,
  useEstimateV3AmountsUnavailable,
  useEstimateV3IsActive,
  useEstimateV3LineTotalHours,
  V3LineStateControls,
  V3UnitField,
} from "@/components/estimates/v3/V3LineCells";
import { formatDecimalInput, parseHoursPerUnit } from "@/lib/numeric-input/parsers";
import {
  formatMajorationPercentInput,
  parseAmountDraft,
  parseCoefficientDraft,
  parseLineHoursDraft,
  parseMajorationPercentToCoefficient,
  parseQuantityInput,
  type EstimateItem,
  type LaborRole,
} from "@/components/estimates/components/estimate-editor-row/shared";
import { useEstimateEditorRowActions } from "@/components/estimates/context/EstimateEditorRowActionsContext";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import {
  ESTIMATE_LINE_NATURE_LABELS,
  resolveEstimateLineNature,
  selectableEstimateLineNatures,
  type EstimateLineNature,
} from "@/lib/estimates/line-nature";

type MobileEstimateLineEditorProps = {
  open: boolean;
  item: EstimateItem;
  itemNumber: string | null;
  estimateCurrency: SupportedEstimateCurrency;
  unitValue: string;
  supplyTypes: SupplyType[];
  laborRoles: LaborRole[];
  isReadOnly: boolean;
  isLaborSplitEnabled: boolean;
  canGoPrevious: boolean;
  canGoNext: boolean;
  onOpenChange: (open: boolean) => void;
  onGoPrevious: () => void;
  onGoNext: () => void;
};

function Field({
  label,
  children,
}: Readonly<{
  label: ReactNode;
  children: ReactNode;
}>) {
  return (
    <label className="block min-w-0">
      <span className="form-label mb-2 block text-xs">{label}</span>
      {children}
    </label>
  );
}

function SectionTitle({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <h3 className="text-xs font-bold uppercase tracking-widest text-slate-500">
      {children}
    </h3>
  );
}

export function MobileEstimateLineEditor({
  open,
  item,
  itemNumber,
  estimateCurrency,
  unitValue,
  supplyTypes,
  laborRoles,
  isReadOnly,
  isLaborSplitEnabled,
  canGoPrevious,
  canGoNext,
  onOpenChange,
  onGoPrevious,
  onGoNext,
}: Readonly<MobileEstimateLineEditorProps>) {
  const {
    onPatchItem,
    onUnitChange,
    onUnitCommit,
  } = useEstimateEditorRowActions();
  const majorationPercent = formatMajorationPercentInput(item.h_mo_majoration);
  const inputClassName = "form-input min-h-12 w-full text-base";
  const lineLabel = item.title || "sans titre";
  // Lot 2, sous-lot 2.6b (A13, D-c) : sur une v3, l’unité vient du référentiel (`unit_code`) et les heures se
  // saisissent par unité ; les heures totales Q × h/u sont celles du moteur, en lecture seule. Jamais `description`
  // ni `h_mo`.
  const isV3 = useEstimateV3IsActive();
  const amountsUnavailable = useEstimateV3AmountsUnavailable();
  const v3TotalHours = useEstimateV3LineTotalHours(item);
  const v3HoursPerUnit = (
    field: "h_mo_per_unit" | "h_mo_atelier_per_unit" | "h_mo_chantier_per_unit",
    ariaLabel: string,
  ) => (
    <DecimalDraftInput
      className={inputClassName}
      formulaCell={{ item, field }}
      value={item[field] ?? null}
      emptyValue={0}
      disabled={isReadOnly}
      parseValue={parseHoursPerUnit}
      aria-label={ariaLabel}
      onValueChange={(value) => onPatchItem(item.id, { [field]: value }, { persist: false })}
      onValueCommit={(value) => onPatchItem(item.id, { [field]: value }, { persist: true })}
    />
  );

  const inset = useKeyboardInset();
  const height = useVisibleViewportHeight();
  const compact = !!height && height < 460;
  const low = !!height && height < 220;
  const saveLabel = useContext(EstimateSaveLabel);
  const marker = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [refused, setRefused] = useState(false);
  const meta = isV3 ? resolveEstimateV3MobileLineMeta(item) : null;
  const unit = meta?.unitValue ?? (unitValue || "u");
  const sale = mobileSale(item, isV3, estimateCurrency, amountsUnavailable);
  const status = isReadOnly ? "Lecture seule" : refused ? "Saisie à corriger"
    : editing ? "Montants avant saisie" : saveLabel;

  // The keyboard may pan the visual viewport as well as resize it. Keep just the field in view.
  useEffect(() => {
    const field = document.activeElement;
    if (field instanceof HTMLInputElement && marker.current?.contains(field)) {
      field.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [height, inset]);

  function leaveLine(next: () => void) {
    const body = marker.current;
    const field = document.activeElement;
    // Touch browsers do not always move focus to buttons. Keep the existing commit-on-blur contract.
    if (field instanceof HTMLElement && body?.contains(field)) field.blur();
    const invalid = body?.querySelector<HTMLElement>('input[aria-invalid="true"]:enabled, input:invalid, select[aria-invalid="true"]:enabled');
    if (invalid) {
      setRefused(true);
      const panel = invalid.closest("details");
      if (panel) panel.open = true;
      invalid.focus();
      invalid.scrollIntoView?.({ block: "nearest" });
      return;
    }
    setRefused(false);
    setEditing(false);
    next();
  }

  const navigation = (
    <div className="flex w-full gap-2">
      <Button variant="outline" type="button" className="min-h-11 flex-1" onClick={() => leaveLine(onGoPrevious)}
        disabled={!canGoPrevious}>Précédente</Button>
      <Button variant="outline" type="button" className="min-h-11 flex-1" onClick={() => leaveLine(onGoNext)}
        disabled={!canGoNext}>Suivante</Button>
    </div>
  );

  return (
    <Modal.Root open={open} onOpenChange={next => next ? onOpenChange(true) : leaveLine(() => onOpenChange(false))}>
      <Modal.Content
        containerClassName="!absolute inset-x-0 bottom-0 mx-auto !w-full !max-w-3xl"
        className="flex max-h-dvh flex-col overflow-hidden rounded-b-none rounded-t-card border-x-0 border-b-0 p-0"
        style={{ marginBottom: inset, maxHeight: height || undefined }}
        data-testid="estimate-mobile-line-editor"
      >
        <Modal.Header className={low
          ? "mb-0 shrink-0 items-center gap-2 border-b border-border px-2 py-1"
          : "mb-0 shrink-0 flex-col gap-1 border-b border-border px-4 py-2"}>
          <div className={low ? "contents" : "flex w-full items-center gap-2"}>
            <div className="min-w-0 flex-1">
              <Modal.Title className="truncate text-base font-semibold" title={lineLabel}>
                {itemNumber && <span className="mr-2 text-muted-foreground">{itemNumber}</span>}{lineLabel}
              </Modal.Title>
              <p className="truncate text-xs text-muted-foreground" role="status">{status}</p>
            </div>
            {refused && <Button variant="ghost" type="button" onClick={() => onOpenChange(false)} aria-label="Abandonner la saisie invalide">Ignorer</Button>}
            <Button className="order-last min-h-11 shrink-0" type="button" data-modal-autofocus="true"
              onClick={() => leaveLine(() => onOpenChange(false))}>{isReadOnly ? "Fermer" : "Terminer"}</Button>
          </div>
          <div className={`flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm tabular-nums [overflow-wrap:anywhere] ${low ? "max-w-[65%] justify-end" : "w-full justify-between"}`}
            data-testid="estimate-mobile-line-summary" role="group" aria-label="Valeurs de la ligne">
            {meta?.metaLabel ? <strong>{meta.metaLabel}</strong> : <>
              <span><span className="sr-only">Quantité </span>{formatDecimalInput(item.quantity ?? 0)} {unit}</span>
              <span className="text-muted-foreground">{sale.price}</span>
              {sale.total && <strong>{isV3 ? "Net HT" : "Total HT"} {sale.total}</strong>}
            </>}
          </div>
        </Modal.Header>

        <Modal.Body
          key={item.id}
          className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 ${low ? "py-0" : "py-4"}`}
        >
          <div ref={marker} className="space-y-4"
            // A capture-phase render restores the old controlled value before the input's onChange.
            onInput={event => {
              setRefused(false);
              setEditing(event.target instanceof HTMLInputElement &&
                (event.target.inputMode === "decimal" || event.target.hasAttribute("data-formula-input")));
            }}
            onBlurCapture={event => {
              setEditing(false);
              if (event.target.getAttribute("aria-invalid") === "true") setRefused(true);
            }}>
          <section className="space-y-4" aria-label="Essentiel">
            <Field label="Désignation">
              <input
                className={inputClassName}
                value={item.title}
                disabled={isReadOnly}
                data-testid="estimate-mobile-line-title-input"
                onChange={(event) =>
                  onPatchItem(
                    item.id,
                    { title: event.currentTarget.value },
                    { persist: false },
                  )
                }
                onBlur={(event) =>
                  onPatchItem(
                    item.id,
                    { title: event.currentTarget.value },
                    { persist: true },
                  )
                }
              />
            </Field>
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-4">
              <Field label="Quantité">
                <DecimalDraftInput
                  className={inputClassName}
                  formulaCell={{ item, field: "quantity" }}
                  value={item.quantity ?? 0}
                  disabled={isReadOnly}
                  parseValue={parseQuantityInput}
                  aria-label={`Quantité pour ${lineLabel}`}
                  onValueChange={(value) =>
                    onPatchItem(item.id, { quantity: value }, { persist: false })
                  }
                  onValueCommit={(value) =>
                    onPatchItem(item.id, { quantity: value }, { persist: true })
                  }
                />
              </Field>
              <Field label="Unité">
                {isV3 ? (
                  <V3UnitField item={item} className={inputClassName} isReadOnly={isReadOnly} onPatchItem={onPatchItem} />
                ) : (
                  <input
                    className={inputClassName}
                    value={unitValue}
                    aria-label={`Unité pour ${lineLabel}`}
                    list="estimate-unit-options"
                    disabled={isReadOnly}
                    onChange={(event) =>
                      onUnitChange(item.id, event.currentTarget.value)
                    }
                    onBlur={() => onUnitCommit(item.id)}
                  />
                )}
              </Field>
            </div>
          </section>

          <section className="space-y-4 rounded-card border border-info-border bg-info-subtle/60 p-4" aria-label="Fournitures">
            <SectionTitle>Fournitures</SectionTitle>
            <Field label="Prix d’achat unitaire HT">
              <DecimalDraftInput
                className={inputClassName}
                formulaCell={{ item, field: "unit_price_ht_cents" }}
                value={(item.unit_price_ht_cents ?? 0) / 100}
                disabled={isReadOnly}
                data-unit-cost=""
                inputMode="text"
                invalidInputMessage={PURCHASE_PRICE_ERROR}
                parseValue={(raw) => {
                  if (!isFormula(raw)) return parseAmountDraft(raw);
                  const cents = parsePurchasePriceCents(raw, estimateCurrency);
                  return cents === null ? null : cents / 100;
                }}
                aria-label={`Prix d’achat unitaire HT pour ${lineLabel}`}
                onValueChange={(value) =>
                  onPatchItem(
                    item.id,
                    { unit_price_ht_cents: Math.round(value * 100) },
                    { persist: false },
                  )
                }
                onValueCommit={(value) =>
                  onPatchItem(
                    item.id,
                    { unit_price_ht_cents: Math.round(value * 100) },
                    { persist: true },
                  )
                }
              />
            </Field>
          </section>

          {isV3 ? (
            <section className="space-y-4 rounded-card border border-border p-4" aria-label="Prix de vente">
              <SectionTitle>Prix de vente</SectionTitle>
              <Field label={<UiText value="PU de vente imposé HT" />}>
                <V3ImposedPuField item={item} className={inputClassName} isReadOnly={isReadOnly} onPatchItem={onPatchItem} />
              </Field>
            </section>
          ) : null}

          <section className="space-y-4" aria-label="Nature et statut">
            <Field label="Nature de ligne">
              <select
                className={`${inputClassName} form-select`}
                value={resolveEstimateLineNature(item)}
                aria-label={`Nature de ligne pour ${lineLabel}`}
                disabled={isReadOnly}
                onChange={(event) =>
                  onPatchItem(
                    item.id,
                    {
                      line_nature: event.currentTarget
                        .value as EstimateLineNature,
                    },
                    { persist: true },
                  )
                }
              >
                {selectableEstimateLineNatures({ printsPoseOnly: isV3, current: resolveEstimateLineNature(item) }).map((nature) => (
                  <option key={nature} value={nature}>
                    {ESTIMATE_LINE_NATURE_LABELS[nature]}
                  </option>
                ))}
              </select>
            </Field>
            {isV3 ? (
              <div className="min-w-0">
                <span className="form-label mb-2 block text-xs">Statut et TVA</span>
                <V3LineStateControls item={item} isReadOnly={isReadOnly} onPatchItem={onPatchItem} />
              </div>
            ) : null}
          </section>

          <section className="space-y-4 rounded-card border border-warning-border bg-warning-subtle/70 p-4" aria-label="Main d’œuvre">
            <SectionTitle>Main d’œuvre</SectionTitle>
            {isV3 ? (
              <>
                {isLaborSplitEnabled ? (
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="Heures atelier par unité">
                      {v3HoursPerUnit("h_mo_atelier_per_unit", `Heures de main-d’œuvre en atelier par unité pour ${lineLabel}`)}
                    </Field>
                    <Field label="Heures chantier par unité">
                      {v3HoursPerUnit("h_mo_chantier_per_unit", `Heures de main-d’œuvre sur chantier par unité pour ${lineLabel}`)}
                    </Field>
                  </div>
                ) : (
                  <Field label="Heures de main d’œuvre par unité">
                    {v3HoursPerUnit("h_mo_per_unit", `Heures de main-d’œuvre par unité pour ${lineLabel}`)}
                  </Field>
                )}
                <p className="text-xs text-slate-600">
                  {"Total de la ligne (Qté × h/u) : "}
                  <output aria-label={`Heures de main-d’œuvre totales pour ${lineLabel}`} className="font-semibold tabular-nums">
                    {formatEstimateV3Hours(v3TotalHours)}
                  </output>
                  {" h"}
                </p>
              </>
            ) : isLaborSplitEnabled ? (
              <div className="grid grid-cols-2 gap-4">
                <Field label="Heures atelier">
                  <DecimalDraftInput
                    className={inputClassName}
                    formulaCell={{ item, field: "h_mo_atelier" }}
                    value={item.h_mo_atelier ?? 0}
                    disabled={isReadOnly}
                    parseValue={parseLineHoursDraft}
                    aria-label={`Heures de main-d’œuvre en atelier pour ${lineLabel}`}
                    onValueChange={(value) =>
                      onPatchItem(item.id, { h_mo_atelier: value }, { persist: false })
                    }
                    onValueCommit={(value) =>
                      onPatchItem(item.id, { h_mo_atelier: value }, { persist: true })
                    }
                  />
                </Field>
                <Field label="Heures chantier">
                  <DecimalDraftInput
                    className={inputClassName}
                    formulaCell={{ item, field: "h_mo_chantier" }}
                    value={item.h_mo_chantier ?? 0}
                    disabled={isReadOnly}
                    parseValue={parseLineHoursDraft}
                    aria-label={`Heures de main-d’œuvre sur chantier pour ${lineLabel}`}
                    onValueChange={(value) =>
                      onPatchItem(item.id, { h_mo_chantier: value }, { persist: false })
                    }
                    onValueCommit={(value) =>
                      onPatchItem(item.id, { h_mo_chantier: value }, { persist: true })
                    }
                  />
                </Field>
              </div>
            ) : (
              <Field label="Heures de main d’œuvre">
                <DecimalDraftInput
                  className={inputClassName}
                  formulaCell={{ item, field: "h_mo" }}
                  value={item.h_mo ?? 0}
                  disabled={isReadOnly}
                  parseValue={parseLineHoursDraft}
                  aria-label={`Heures de main-d’œuvre pour ${lineLabel}`}
                  onValueChange={(value) =>
                    onPatchItem(item.id, { h_mo: value }, { persist: false })
                  }
                  onValueCommit={(value) =>
                    onPatchItem(item.id, { h_mo: value }, { persist: true })
                  }
                />
              </Field>
            )}
          </section>

          <details className="rounded-card border border-slate-200 bg-surface">
            <summary className="flex min-h-12 cursor-pointer items-center px-4 text-sm font-semibold text-slate-700">
              Paramètres avancés
            </summary>
            <div className="space-y-4 border-t border-slate-200 p-4">
              <div className="grid grid-cols-2 gap-4">
                <Field label="Famille FO">
                  <EstimateTypeCombobox
                    key={`${item.id}:fo`}
                    className={inputClassName}
                    value={item.supply_type_id}
                    options={supplyTypes.map((type) => ({ id: type.id, code: type.code, label: type.name }))}
                    label={`Famille FO pour ${lineLabel}`}
                    emptyLabel="Aucune famille"
                    disabled={isReadOnly}
                    onCommit={(id) => onPatchItem(item.id, { supply_type_id: id }, { persist: true })}
                  />
                </Field>
                <Field label="Coefficient K FO">
                  <DecimalDraftInput
                    className={inputClassName}
                    value={isV3 ? effectiveKfoValue(item.k_fo, item.fo_provision) : item.k_fo ?? 1}
                    emptyValue={1}
                    disabled={isReadOnly}
                    commitOnUnchangedBlur={!isV3}
            parseValue={isV3 ? parseKfoDraft : parseCoefficientDraft}
                    title={KFO_HELP}
                    aria-label={`Coefficient fourniture K FO pour ${lineLabel}`}
                    onValueChange={(value) =>
                      onPatchItem(item.id, { k_fo: value, ...(isV3 ? { k_fo_manual: true } : {}) }, { persist: false })
                    }
                    onValueCommit={(value) =>
                      onPatchItem(item.id, { k_fo: value, ...(isV3 ? { k_fo_manual: true } : {}) }, { persist: true })
                    }
                  />
                </Field>
              </div>

              <Field label="Majoration main d’œuvre (%)">
                <DecimalDraftInput
                  className={inputClassName}
                  min={0}
                  step="0.1"
                  value={Number(majorationPercent)}
                  // P-11 : « % » saisi (100 = neutre) → coefficient borné à [0 ; 10] ; vidé → ×1.
                  parseValue={parseMajorationPercentToCoefficient}
                  emptyValue={1}
                  aria-label={`Majoration de main-d’œuvre en pourcentage pour ${lineLabel}`}
                  disabled={isReadOnly}
                  onValueChange={(value) => onPatchItem(item.id, { h_mo_majoration: value }, { persist: false })}
                  onValueCommit={(value) => onPatchItem(item.id, { h_mo_majoration: value }, { persist: true })}
                />
              </Field>

              {isLaborSplitEnabled ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="Rôle atelier">
                      <EstimateTypeCombobox
                        key={`${item.id}:atelier`}
                        className={inputClassName}
                        value={item.labor_role_atelier_id ?? null}
                        options={laborRoles.map((role) => ({ id: role.id, label: role.name, detail: `${formatCurrency(resolveLaborRoleHourlyRate(role, "atelier"), "EUR")} / h`, disabled: !role.is_active }))}
                        label={`Rôle de main-d’œuvre en atelier pour ${lineLabel}`}
                        emptyLabel="Aucun rôle"
                        disabled={isReadOnly}
                        onCommit={(id) => onPatchItem(item.id, { labor_role_atelier_id: id }, { persist: true })}
                      />
                    </Field>
                    <Field label="K MO atelier">
                      <DecimalDraftInput
                        className={inputClassName}
                        value={item.k_mo_atelier ?? 1}
                        emptyValue={1}
                        disabled={isReadOnly}
                        parseValue={parseCoefficientDraft}
                        aria-label={`Coefficient de main-d’œuvre en atelier pour ${lineLabel}`}
                        onValueChange={(value) =>
                          onPatchItem(item.id, { k_mo_atelier: value }, { persist: false })
                        }
                        onValueCommit={(value) =>
                          onPatchItem(item.id, { k_mo_atelier: value }, { persist: true })
                        }
                      />
                    </Field>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="Rôle chantier">
                      <EstimateTypeCombobox
                        key={`${item.id}:chantier`}
                        className={inputClassName}
                        value={item.labor_role_chantier_id ?? null}
                        options={laborRoles.map((role) => ({ id: role.id, label: role.name, detail: `${formatCurrency(resolveLaborRoleHourlyRate(role, "chantier"), "EUR")} / h`, disabled: !role.is_active }))}
                        label={`Rôle de main-d’œuvre sur chantier pour ${lineLabel}`}
                        emptyLabel="Aucun rôle"
                        disabled={isReadOnly}
                        onCommit={(id) => onPatchItem(item.id, { labor_role_chantier_id: id }, { persist: true })}
                      />
                    </Field>
                    <Field label="K MO chantier">
                      <DecimalDraftInput
                        className={inputClassName}
                        value={item.k_mo_chantier ?? 1}
                        emptyValue={1}
                        disabled={isReadOnly}
                        parseValue={parseCoefficientDraft}
                        aria-label={`Coefficient de main-d’œuvre sur chantier pour ${lineLabel}`}
                        onValueChange={(value) =>
                          onPatchItem(item.id, { k_mo_chantier: value }, { persist: false })
                        }
                        onValueCommit={(value) =>
                          onPatchItem(item.id, { k_mo_chantier: value }, { persist: true })
                        }
                      />
                    </Field>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4">
                  <Field label="Rôle main d’œuvre">
                    <EstimateTypeCombobox
                        key={`${item.id}:default`}
                        className={inputClassName}
                        value={item.labor_role_id ?? null}
                        options={laborRoles.map((role) => ({ id: role.id, label: role.name, detail: `${formatCurrency(resolveLaborRoleHourlyRate(role, "default"), "EUR")} / h`, disabled: !role.is_active }))}
                        label={`Rôle de main-d’œuvre pour ${lineLabel}`}
                        emptyLabel="Aucun rôle"
                        disabled={isReadOnly}
                        onCommit={(id) => onPatchItem(item.id, { labor_role_id: id }, { persist: true })}
                      />
                  </Field>
                  <Field label="Coefficient K MO">
                    <DecimalDraftInput
                      className={inputClassName}
                      value={item.k_mo ?? 1}
                      emptyValue={1}
                      disabled={isReadOnly}
                      parseValue={parseCoefficientDraft}
                      aria-label={`Coefficient main-d’œuvre K MO pour ${lineLabel}`}
                      onValueChange={(value) =>
                        onPatchItem(item.id, { k_mo: value }, { persist: false })
                      }
                      onValueCommit={(value) =>
                        onPatchItem(item.id, { k_mo: value }, { persist: true })
                      }
                    />
                  </Field>
                </div>
              )}
            </div>
          </details>
          </div>
          {compact && <div className="mt-4">{navigation}</div>}
        </Modal.Body>

        {!compact && <Modal.Footer className="mt-0 shrink-0 border-t border-border bg-surface px-4 pb-[calc(var(--space-2)+env(safe-area-inset-bottom))] pt-2">
          {navigation}
        </Modal.Footer>}
      </Modal.Content>
    </Modal.Root>
  );
}
