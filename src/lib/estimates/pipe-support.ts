export type Layout = { spacing: number; tubes: number; insulated: number };

// Quantities are stored to three decimals. Round each share only after splitting the run.
export function supportQuantities({ spacing, tubes, insulated }: Layout) {
  if (!Number.isFinite(spacing) || spacing <= 0 || !Number.isSafeInteger(tubes) || tubes < 1 ||
    !Number.isFinite(insulated) || insulated < 0 || insulated > 100) return null;
  const mm = Math.round(spacing * 1000);
  const share = Math.round(insulated * 1000);
  if (mm / 1000 !== spacing || share / 1000 !== insulated) return null;
  const lined = Math.round((100000 - share) * 10 / mm) / 1000;
  const cold = Math.round(share * 10 / mm) / 1000;
  const point = Math.round(1000000 / (mm * tubes)) / 1000;
  if (!point ||
    (!lined && insulated < 100) || (!cold && insulated > 0)) return null;
  return { lined, insulated: cold, point };
}
