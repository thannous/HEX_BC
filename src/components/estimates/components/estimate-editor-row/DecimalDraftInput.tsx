"use client";

import {
  forwardRef,
  useId,
  useState,
  useRef,
  type FocusEventHandler,
  type InputHTMLAttributes,
} from "react";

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
};

export const DecimalDraftInput = forwardRef<
  HTMLInputElement,
  DecimalDraftInputProps
>(function DecimalDraftInput(
  {
    value,
    onValueChange,
    onValueCommit,
    onFocus,
    onBlur,
    emptyValue,
    commitOnUnchangedBlur = true,
    parseValue = parseDecimalDraft,
    describesInvalidDraft = true,
    ...inputProps
  },
  ref,
) {
  const edited = useRef(false);
  const [draftValue, setDraftValue] = useState<string | null>(null);
  // The draft refused when the field was left, announced once (see InvalidDraftReason).
  const [refusedDraft, setRefusedDraft] = useState<string | null>(null);
  const errorId = useId();

  const resolve = (raw: string): number | null => {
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
        inputMode="decimal"
        value={draftValue ?? formatDecimalInput(value)}
        aria-invalid={invalid || inputProps["aria-invalid"]}
        aria-describedby={describedByIds(inputProps["aria-describedby"], describesReason && errorId)}
        title={invalid ? NUMERIC_INPUT_ERROR : inputProps.title}
        onFocus={(event) => {
          edited.current = false;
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
          event.currentTarget.setCustomValidity(parsed === null ? NUMERIC_INPUT_ERROR : "");
        }}
        onBlur={(event) => {
          const nextValue = event.currentTarget.value;
          onBlur?.(event);
          if (!commitOnUnchangedBlur && !edited.current) {
            setDraftValue(null);
            setRefusedDraft(null);
            return;
          }
          const parsed = resolve(nextValue);
          if (parsed === null) {
            event.currentTarget.setCustomValidity(NUMERIC_INPUT_ERROR);
            setRefusedDraft(nextValue);
            // Leave the invalid draft visible without stealing focus from the next control.
            return;
          }
          event.currentTarget.setCustomValidity("");
          setDraftValue(null);
          setRefusedDraft(null);
          onValueChange?.(parsed);
          onValueCommit(parsed);
        }}
      />
      {describesReason ? (
        <InvalidDraftReason id={errorId} refusedDraft={refusedDraft}>{NUMERIC_INPUT_ERROR}</InvalidDraftReason>
      ) : null}
    </>
  );
});
