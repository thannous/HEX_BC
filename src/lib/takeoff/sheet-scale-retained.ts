import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";

/** The ratios retained for the sheets of one file of the preparation. */
export type SheetScales = NonNullable<TakeoffPreparationSource["sheet_scales"]>;

/** A sheet whose ratio a cote pointed on it agrees with, and the file the cote was pointed on. */
export type CheckedSheetScale = { documentId: string; page: number; denominator: number; sha256: string };

/**
 * A file's retained ratios with one sheet's ratio confirmed by a pointed cote. The other sheets keep theirs when they
 * were retained on the same file; ratios retained on another revision of the file do not hold for this one.
 */
export function withConfirmedSheetScale(
  current: SheetScales | undefined,
  sheet: Pick<CheckedSheetScale, "page" | "denominator" | "sha256">,
): SheetScales {
  const kept = current?.sha256 === sheet.sha256 ? current.pages.filter(({ page }) => page !== sheet.page) : [];
  return {
    sha256: sheet.sha256,
    pages: [...kept, { page: sheet.page, denominator: sheet.denominator, basis: "confirmed" as const }]
      .sort((left, right) => left.page - right.page),
  };
}
