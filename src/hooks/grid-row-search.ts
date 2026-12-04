import type { GridModel } from "@/hooks/useGridNavigation";

export function findRowWithColumn(
  model: GridModel,
  columnKey: string,
  from: number,
  to: number
): number {
  const step = from <= to ? 1 : -1;
  for (let index = from; step > 0 ? index <= to : index >= to; index += step) {
    if (model.rowColumns[index]?.includes(columnKey)) return index;
  }
  return -1;
}
