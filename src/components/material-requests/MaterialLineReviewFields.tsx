"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { materialRequestLineInputSchema, type MaterialRequestLineInput } from "@/lib/material-requests/contracts";

/**
 * The fields of one line under review (TI-740), shared by the review of a pasted text and the assistant's draft of a
 * dictated request (TI-744): the quantity as typed, the line's text fields, and the gestures that clear a doubt.
 */
export type MaterialLineReviewRow = { id: number; line: MaterialRequestLineInput; quantity: string };
export type MaterialLineField = { key: Exclude<keyof MaterialRequestLineInput, "quantity">; label: string; max: number };

/** A typed quantity: undefined when empty, NaN when it is not a positive number with three decimals at most. */
export function quantityInput(text: string): number | undefined {
  const clean = text.trim();
  if (!clean) return undefined;
  return /^\d+(?:[.,]\d{1,3})?$/.test(clean) ? Number(clean.replace(",", ".")) : NaN;
}

export function readReviewRow(row: MaterialLineReviewRow): MaterialRequestLineInput {
  const fields: MaterialRequestLineInput = { ...row.line, quantity: quantityInput(row.quantity) };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

export function validReviewQuantity(row: MaterialLineReviewRow) {
  return materialRequestLineInputSchema.shape.quantity.safeParse(quantityInput(row.quantity)).success;
}

export function MaterialLineReviewFields({ row, name, fields, disabled, onChange, verify = [], children }: {
  row: MaterialLineReviewRow;
  name: string;
  /** The fields in their order; "quantity" places the quantity. */
  fields: ReadonlyArray<MaterialLineField | "quantity">;
  disabled: boolean;
  onChange(row: MaterialLineReviewRow): void;
  /** One gesture per doubt shown on the line, offered once its quantity is a valid figure. */
  verify?: ReadonlyArray<{ label: string; onVerify(): void }>;
  /** The line's own actions and panels. */
  children?: ReactNode;
}) {
  const validQuantity = validReviewQuantity(row);
  return (
    <fieldset disabled={disabled} aria-label={name} className="space-y-2">
      {row.line.original_text ? <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{row.line.original_text}</p> : null}
      <div className="grid gap-2 sm:grid-cols-2" onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement
          && !event.nativeEvent.isComposing) event.preventDefault();
      }}>
        {fields.map((field) => field === "quantity" ? (
          <label key="quantity" className="text-xs">
            Quantité
            <Input size="sm" inputMode="decimal" value={row.quantity} aria-invalid={!validQuantity}
              maxLength={14} onChange={(event) => onChange({ ...row, quantity: event.currentTarget.value })} />
          </label>
        ) : (
          <label key={field.key} className="text-xs">
            {field.label}
            <Input size="sm" value={String(row.line[field.key] ?? "")} maxLength={field.max} onChange={(event) => onChange({
              ...row, line: { ...row.line, [field.key]: event.currentTarget.value || undefined },
            })} />
          </label>
        ))}
      </div>
      {!validQuantity ? <p role="alert" className="text-xs text-destructive">Saisissez une quantité positive avec trois décimales au plus.</p> : null}
      {verify.map(({ label, onVerify }) => (
        <Button key={label} type="button" variant="ghost" size="sm" disabled={!validQuantity || !row.quantity} onClick={onVerify}>
          {label}
        </Button>
      ))}
      {children}
    </fieldset>
  );
}
