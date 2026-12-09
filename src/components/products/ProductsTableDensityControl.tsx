"use client";

import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";

import type { ProductsTableDensity } from "@/components/products/products-table-density";

import styles from "./ProductsTableDensityControl.module.css";

const CHOICES: Array<{ value: ProductsTableDensity; label: string }> = [
  { value: "compact", label: "Compacte" },
  { value: "comfortable", label: "Confortable" },
];

/** « Compacte / Confortable »: the height of the rows of the products table. */
export function ProductsTableDensityControl({
  value,
  onChange,
}: {
  value: ProductsTableDensity;
  onChange: (density: ProductsTableDensity) => void;
}) {
  return (
    <SegmentedControl
      aria-label="Affichage des lignes"
      value={value}
      className={styles.choices}
      onValueChange={(next) => {
        if (next === "compact" || next === "comfortable") onChange(next);
      }}
    >
      <SegmentedControlIndicator className={styles.indicator} />
      {CHOICES.map((choice) => (
        <SegmentedControlItem key={choice.value} value={choice.value} className={styles.choice}>
          {choice.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}
