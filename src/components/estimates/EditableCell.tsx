"use client";

import {
  useCallback,
  useId,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";

import type {
  SpreadsheetCell,
  useSpreadsheetNavigation,
} from "@/hooks/useSpreadsheetNavigation";
import { useCellFormula, type FormulaCell } from "./context/EstimateFormulas";
import { isFormula, MEASURE_FORMULA_ERROR } from "@/lib/estimates/purchase-price-input";
import { InvalidDraftReason } from "@/components/ui/invalid-draft-reason";
import { NUMERIC_INPUT_ERROR } from "@/lib/numeric-input/parsers";

type EditableCellInputType = "text" | "number";
type EditableCellValue = string | number | null | undefined;

export type EditableCellProps<TCommitValue = string> = {
  cell: SpreadsheetCell;
  formulaCell?: FormulaCell;
  navigation: ReturnType<typeof useSpreadsheetNavigation>;
  value: EditableCellValue;
  onChange: (value: string) => void;
  onCommit: (value: TCommitValue) => void;
  readOnly?: boolean;
  className?: string;
  inputClassName?: string;
  placeholder?: string;
  ariaLabel?: string;
  formatDisplayValue?: (value: EditableCellValue) => string;
  parseOnCommit?: (value: string) => TCommitValue;
  isValidInput?: (value: string) => boolean;
  invalidInputMessage?: string;
  type?: EditableCellInputType;
  inputMode?: "decimal" | "numeric" | "text";
  step?: number | string;
  min?: number | string;
  max?: number | string;
};

const HIDDEN_EDITOR_STYLE: CSSProperties = {
  position: "absolute",
  inset: 0,
  opacity: 0,
  pointerEvents: "none",
};

function joinClassNames(...classNames: Array<string | false | null | undefined>) {
  return classNames.filter(Boolean).join(" ");
}

function toInputValue(value: EditableCellValue) {
  if (value === null || value === undefined) {
    return "";
  }

  return String(value);
}

export function EditableCell<TCommitValue = string>({
  cell,
  formulaCell,
  navigation,
  value,
  onChange,
  onCommit,
  readOnly = false,
  className,
  inputClassName,
  placeholder,
  ariaLabel,
  formatDisplayValue,
  parseOnCommit,
  isValidInput,
  invalidInputMessage: inputError = NUMERIC_INPUT_ERROR,
  type = "text",
  inputMode,
  step,
  min,
  max,
}: EditableCellProps<TCommitValue>) {
  const cellProps = navigation.getCellProps(cell);
  const editorProps = navigation.getEditorProps<HTMLInputElement>(cell);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const isEditing = navigation.isCellEditing(cell);
  const propInputValue = toInputValue(value);

  // Keep a local editing value so intermediate keystrokes are not clobbered
  // by the parent re-rendering with a converted (e.g. cents→euros) value.
  const [localEditingValue, setLocalEditingValue] = useState<string | null>(null);
  // The draft refused when the cell was left, announced once (see InvalidDraftReason).
  const [refusedDraft, setRefusedDraft] = useState<string | null>(null);
  const errorId = useId();
  const cancelling = useRef(false);
  const edited = useRef(false);
  const openedFormula = useRef(false);
  const formula = useCellFormula(formulaCell);
  const invalidInputMessage = formulaCell?.field === "quantity" && localEditingValue !== null && isFormula(localEditingValue)
    ? MEASURE_FORMULA_ERROR : inputError;
  const invalid = localEditingValue !== null && isValidInput !== undefined && !isValidInput(localEditingValue);

  // A draft can be revalidated while the editor is closed (e.g. the currency changed).
  useEffect(() => {
    if (refusedDraft !== null) {
      inputRef.current?.setCustomValidity(invalid ? invalidInputMessage : "");
    }
  }, [invalid, invalidInputMessage, refusedDraft]);

  // Keep a refused draft available for correction until the user commits or cancels it.
  const showDraft = isEditing || invalid || refusedDraft !== null;
  const inputValue = showDraft && localEditingValue !== null
    ? localEditingValue
    : propInputValue;

  const displayValue = useMemo(() => {
    if (formatDisplayValue) {
      return formatDisplayValue(value);
    }

    return propInputValue;
  }, [formatDisplayValue, propInputValue, value]);

  const showPlaceholder = displayValue.trim().length === 0 && Boolean(placeholder);
  const displayContent = showPlaceholder ? placeholder : displayValue || " ";

  const handleEditorRef = useCallback(
    (element: HTMLInputElement | null) => {
      inputRef.current = element;
      editorProps.ref(element);
    },
    [editorProps]
  );

  const handleCellClick = useCallback(() => {
    // With the grid engine a mouse click selects the cell; editing starts by
    // typing, F2 or a double click, like in a spreadsheet. A touch or pen tap
    // still opens the editor: the engine answers for the press being handled.
    if (readOnly || isEditing || navigation.selectsOnClick) {
      return;
    }

    inputRef.current?.focus();
  }, [isEditing, navigation, readOnly]);

  const handleCellDoubleClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (readOnly) {
      return;
    }

    cellProps.onDoubleClick(event);
  }, [cellProps, readOnly]);

  const handleCellKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) {
        return;
      }

      cellProps.onKeyDown(event);
    },
    [cellProps]
  );

  const handleInputBlur = useCallback(
    (event: FocusEvent<HTMLInputElement>) => {
      editorProps.onBlur(event);

      // A reopened invalid price is itself the grid's initial text. Escape must
      // discard that draft without writing a stale value back to the estimate.
      if (cancelling.current) {
        event.currentTarget.setCustomValidity("");
        setLocalEditingValue(null);
        setRefusedDraft(null);
        return;
      }
      const nextValue = event.currentTarget.value;
      if (isValidInput && !isValidInput(nextValue)) {
        event.currentTarget.setCustomValidity(invalidInputMessage);
        setRefusedDraft(nextValue);
        // Leave the invalid draft visible without stealing focus from the next control.
        return;
      }
      event.currentTarget.setCustomValidity("");
      setLocalEditingValue(null);
      setRefusedDraft(null);
      if (!edited.current && openedFormula.current) return;
      if (edited.current) formula.remember(nextValue);
      if (parseOnCommit) {
        onCommit(parseOnCommit(nextValue));
        return;
      }

      onCommit(nextValue as TCommitValue);
    },
    [editorProps, formula, invalidInputMessage, isValidInput, onCommit, parseOnCommit]
  );

  return (
    <div
      {...cellProps}
      onKeyDown={handleCellKeyDown}
      onDoubleClick={handleCellDoubleClick}
      onClick={handleCellClick}
      className={className}
      style={{ position: "relative" }}
      data-estimate-formula={formula.source && !invalid ? "" : undefined}
      title={invalid ? undefined : formula.source ?? undefined}
      aria-readonly={readOnly || undefined}
    >
      {!showDraft ? (
        <span
          className={joinClassNames(
            "editable-cell__display",
            showPlaceholder && "editable-cell__display--placeholder"
          )}
        >
          {displayContent}
        </span>
      ) : null}
      <input
        ref={handleEditorRef}
        tabIndex={editorProps.tabIndex}
        type={type}
        inputMode={inputMode}
        value={inputValue}
        className={inputClassName}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        title={invalid ? invalidInputMessage : undefined}
        step={type === "number" ? step : undefined}
        min={type === "number" ? min : undefined}
        max={type === "number" ? max : undefined}
        disabled={readOnly}
        onFocus={(event) => {
          edited.current = false;
          openedFormula.current = !!formula.source && refusedDraft === null && !invalid;
          if (openedFormula.current && formula.source) {
            event.currentTarget.value = formula.source;
          }
          setLocalEditingValue(event.currentTarget.value);
          editorProps.onFocus(event);
        }}
        onBlur={handleInputBlur}
        onKeyDown={(event) => {
          cancelling.current = !!isValidInput && event.key === "Escape";
          editorProps.onKeyDown(event);
          cancelling.current = false;
        }}
        onChange={(event) => {
          edited.current = true;
          const next = event.target.value;
          setLocalEditingValue(next);
          // A new draft is not the refused one: only leaving the cell announces a refusal.
          setRefusedDraft(null);
          event.currentTarget.setCustomValidity(isValidInput && !isValidInput(next) ? invalidInputMessage : "");
          // Numeric drafts commit atomically on blur: a valid prefix of a later
          // invalid token must not enter autosave while the user is still typing.
          if (!isValidInput) onChange(next);
        }}
        style={showDraft ? undefined : HIDDEN_EDITOR_STYLE}
      />
      {invalid ? (
        <InvalidDraftReason id={errorId} refusedDraft={refusedDraft}>{invalidInputMessage}</InvalidDraftReason>
      ) : null}
    </div>
  );
}
