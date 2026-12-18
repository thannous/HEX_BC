"use client";

import {
  forwardRef,
  useId,
  useState,
  useRef,
  type FocusEventHandler,
  type InputHTMLAttributes,
} from "react";

import { useCellFormula, type FormulaCell } from "../../context/EstimateFormulas";
import { MEASURE_FORMULA_ERROR, parseMeasureFormula } from "@/lib/estimates/purchase-price-input";
import { parseDecimalDraft } from "@/components/estimates/components/estimate-editor-row/shared";
import { describedByIds, InvalidDraftReason } from "@/components/ui/invalid-draft-reason";
import { formatDecimalInput, NUMERIC_INPUT_ERROR } from "@/lib/numeric-input/parsers";

type DecimalDraftInputProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  | "defaultValue"
  | "inputMode"
  | "onBlur"
  | "onChange"
  | "onFocus"
  | "type"
  | "value"
> & {
  value: number | null;
  formulaCell?: FormulaCell;
  onValueChange?: (value: number) => void;
  onValueCommit: (value: number) => void;
  onFocus?: FocusEventHandler<HTMLInputElement>;
  onBlur?: FocusEventHandler<HTMLInputElement>;
  /**
   * Valeur retenue quand le champ est vidé. Une saisie invalide ne la déclenche pas. Fournie par les
   * cellules de coefficient (K FO / K MO = 1) pour ne pas enregistrer 0 par
   * un simple effacement. Sans cette prop, le comportement historique
   * (vide -> 0) est conservé pour les autres cellules (heures, etc.).
   */
  emptyValue?: number;
  /** Only a deliberate edit may switch an automatic coefficient to manual. */
  commitOnUnchangedBlur?: boolean;
  /**
   * Lecture d'un brouillon non vide ; par défaut la grammaire décimale commune. Une grandeur y
   * applique sa précision, ses bornes ou son unité (parseurs de `@/lib/numeric-input/parsers`,
   * ex. « Majoration MO (%) » → coefficient) : la valeur rendue, comme `emptyValue`, est celle
   * transmise à `onValueChange` et `onValueCommit`. `null` garde le brouillon visible en erreur.
   */
  parseValue?: (raw: string) => number | null;
  /**
   * Whether the field names the reason of a refused draft itself (aria-describedby and one
   * announcement when the field is left). `false` when the caller already links its own reason.
   */
  describesInvalidDraft?: boolean;
  inputMode?: "decimal" | "text";
  invalidInputMessage?: string;
};

export const DecimalDraftInput = forwardRef<
  HTMLInputElement,
  DecimalDraftInputProps
>(function DecimalDraftInput(
  {
    value,
    formulaCell,
    onValueChange,
    onValueCommit,
    onFocus,
    onBlur,
    emptyValue,
    commitOnUnchangedBlur = true,
    parseValue = parseDecimalDraft,
    describesInvalidDraft = true,
    inputMode = "decimal",
    invalidInputMessage: inputError = NUMERIC_INPUT_ERROR,
    ...inputProps
  },
  ref,
) {
  const edited = useRef(false);
  const openedFormula = useRef(false);
  const cancelling = useRef(false);
  const formula = useCellFormula(formulaCell);
  const [draftValue, setDraftValue] = useState<string | null>(null);
  // The draft refused when the field was left, announced once (see InvalidDraftReason).
  const [refusedDraft, setRefusedDraft] = useState<string | null>(null);
  const errorId = useId();

  const measure = formulaCell && formulaCell.field !== "unit_price_ht_cents";
  const invalidInputMessage = measure && draftValue?.trimStart().startsWith("=")
    ? MEASURE_FORMULA_ERROR : inputError;
  const resolve = (raw: string): number | null => {
    if (measure && raw.trimStart().startsWith("=")) {
      return parseMeasureFormula(raw, formulaCell.field.endsWith("_per_unit"));
    }
    return raw.trim() === "" ? emptyValue ?? 0 : parseValue(raw);
  };
  const invalid = draftValue !== null && resolve(draftValue) === null;
  const describesReason = invalid && describesInvalidDraft;

  return (
    <>
      <input
        {...inputProps}
        ref={ref}
        type="text"
        inputMode={formulaCell ? "text" : inputMode}
        data-formula-input={formulaCell ? "" : undefined}
        data-estimate-formula={formula.source && !invalid ? "" : undefined}
        value={draftValue ?? formatDecimalInput(value)}
        aria-invalid={invalid || inputProps["aria-invalid"]}
        aria-describedby={describedByIds(inputProps["aria-describedby"], describesReason && errorId)}
        title={invalid ? invalidInputMessage : formula.source ?? inputProps.title}
        onKeyDown={(event) => {
          cancelling.current = !!formulaCell && event.key === "Escape" && !event.nativeEvent.isComposing;
          inputProps.onKeyDown?.(event);
          if (cancelling.current && !event.defaultPrevented) event.currentTarget.blur();
          cancelling.current = false;
        }}
        onFocus={(event) => {
          edited.current = false;
          openedFormula.current = !!formula.source && refusedDraft === null && !invalid;
          if (openedFormula.current && formula.source) {
            event.currentTarget.value = formula.source;
          }
          setDraftValue(event.currentTarget.value);
          onFocus?.(event);
        }}
        onChange={(event) => {
          edited.current = true;
          const nextValue = event.currentTarget.value;
          setDraftValue(nextValue);
          // A new draft is not the refused one: only leaving the field announces a refusal.
          setRefusedDraft(null);
          const parsed = resolve(nextValue);
          event.currentTarget.setCustomValidity(parsed === null ? invalidInputMessage : "");
        }}
        onBlur={(event) => {
          const nextValue = event.currentTarget.value;
          onBlur?.(event);
          if (cancelling.current || (!edited.current && openedFormula.current)) {
            event.currentTarget.setCustomValidity("");
            setDraftValue(null);
            setRefusedDraft(null);
            return;
          }
          if (!commitOnUnchangedBlur && !edited.current) {
            setDraftValue(null);
            setRefusedDraft(null);
            return;
          }
          const parsed = resolve(nextValue);
          if (parsed === null) {
            event.currentTarget.setCustomValidity(invalidInputMessage);
            setRefusedDraft(nextValue);
            // Leave the invalid draft visible without stealing focus from the next control.
            return;
          }
          event.currentTarget.setCustomValidity("");
          setDraftValue(null);
          setRefusedDraft(null);
          if (edited.current) formula.remember(nextValue);
          onValueChange?.(parsed);
          onValueCommit(parsed);
        }}
      />
      {describesReason ? (
        <InvalidDraftReason id={errorId} refusedDraft={refusedDraft}>{invalidInputMessage}</InvalidDraftReason>
      ) : null}
    </>
  );
});
