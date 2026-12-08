"use client";
import { effectiveKfoValue, KFO_HELP } from "@/lib/estimates/unified-kfo";
import { parseKfoDraft } from "@/lib/estimates/editor-values";

import { EstimateTypeCombobox } from "@/components/estimates/EstimateTypeCombobox";
import type { SupplyType } from "@/components/estimates/components/estimate-editor-row/shared";
import { resolveLaborRoleHourlyRate } from "@/lib/estimates/editor-items";

import { type ReactNode } from "react";
import { Modal } from "@/components/ui-legacy/Modal";
import { DecimalDraftInput } from "@/components/estimates/components/estimate-editor-row/DecimalDraftInput";
import { V3ImposedPuField } from "@/components/estimates/v3/V3PuCell";
import { UiText } from "@/components/i18n/ui-copy";
import {
  formatEstimateV3Hours,
  useEstimateV3IsActive,
  useEstimateV3LineTotalHours,
  V3LineStateControls,
  V3UnitField,
} from "@/components/estimates/v3/V3LineCells";
import { parseHoursPerUnit } from "@/lib/numeric-input/parsers";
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
import {
  formatCurrency,
  type SupportedEstimateCurrency,
} from "@/lib/money";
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
  const v3TotalHours = useEstimateV3LineTotalHours(item);
  const v3HoursPerUnit = (
    field: "h_mo_per_unit" | "h_mo_atelier_per_unit" | "h_mo_chantier_per_unit",
    ariaLabel: string,
  ) => (
    <DecimalDraftInput
      className={inputClassName}
      value={item[field] ?? null}
      emptyValue={0}
      disabled={isReadOnly}
      parseValue={parseHoursPerUnit}
      aria-label={ariaLabel}
      onValueChange={(value) => onPatchItem(item.id, { [field]: value }, { persist: false })}
      onValueCommit={(value) => onPatchItem(item.id, { [field]: value }, { persist: true })}
    />
  );

  return (
    <Modal.Root open={open} onOpenChange={onOpenChange}>
      <Modal.Content
        containerClassName="!absolute inset-x-0 bottom-0 !w-full !max-w-none"
        className="flex max-h-[92dvh] flex-col overflow-hidden rounded-b-none rounded-t-card border-x-0 border-b-0 p-0"
        data-testid="estimate-mobile-line-editor"
      >
        <Modal.Header className="mb-0 shrink-0 border-b border-slate-200 px-4 py-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-brand-blue">
              {itemNumber ? `Ligne ${itemNumber}` : "Ligne de chiffrage"}
            </p>
            <Modal.Title className="mt-1 truncate text-lg">
              Modifier la ligne
            </Modal.Title>
          </div>
          <Modal.Close className="shrink-0">Fermer</Modal.Close>
        </Modal.Header>

        <Modal.Body
          key={item.id}
          className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-4"
        >
          <section className="space-y-4" aria-label="Essentiel">
            <SectionTitle>Essentiel</SectionTitle>
            <Field label="Désignation">
              <input
                className={inputClassName}
                value={item.title}
                disabled={isReadOnly}
                data-modal-autofocus="true"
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
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-4">
              <Field label="Quantité">
                <DecimalDraftInput
                  className={inputClassName}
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
                value={(item.unit_price_ht_cents ?? 0) / 100}
                disabled={isReadOnly}
                parseValue={parseAmountDraft}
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
        </Modal.Body>

        <Modal.Footer className="mt-0 shrink-0 border-t border-slate-200 bg-surface px-4 pb-[calc(var(--space-4)+env(safe-area-inset-bottom))] pt-4">
          <div className="mr-auto grid grid-cols-2 gap-4 text-sm">
            <div>
              <span className="block text-xs text-slate-500">P.U. HT</span>
              <strong className="tabular-nums text-slate-800">
                {formatCurrency(item.pu_ht_cents ?? 0, estimateCurrency)}
              </strong>
            </div>
            <div>
              <span className="block text-xs text-slate-500">Total HT</span>
              <strong className="tabular-nums text-slate-900">
                {formatCurrency(item.line_total_ht_cents ?? 0, estimateCurrency)}
              </strong>
            </div>
          </div>
          <div className="flex w-full gap-2">
            <button
              className="btn btn-secondary min-h-11 flex-1"
              type="button"
              onClick={onGoPrevious}
              disabled={!canGoPrevious}
            >
              Précédente
            </button>
            <button
              className="btn btn-secondary min-h-11 flex-1"
              type="button"
              onClick={onGoNext}
              disabled={!canGoNext}
            >
              Suivante
            </button>
            <Modal.Close className="btn btn-primary min-h-11 flex-1 text-on-dark">
              Terminer
            </Modal.Close>
          </div>
        </Modal.Footer>
      </Modal.Content>
    </Modal.Root>
  );
}
