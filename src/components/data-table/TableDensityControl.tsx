"use client";

import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";

import type { TableDensity } from "@/components/data-table/table-density";

import styles from "./TableDensityControl.module.css";

const CHOICES: Array<{ value: TableDensity; label: string }> = [
  { value: "compact", label: "Compacte" },
  { value: "comfortable", label: "Confortable" },
];

/** « Compacte / Confortable »: the height of the rows of a data table. */
export function TableDensityControl({
  value,
  onChange,
}: {
  value: TableDensity;
  onChange: (density: TableDensity) => void;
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
