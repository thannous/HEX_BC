/** The parameter that names the plan file counted, on the affaire's takeoff page. */
export const OBJECT_SHEET_PARAM = "objets";

/** « Compter les objets » on a page of a plan. Apart from the contracts: the screens that hold a door load nothing else of it. */
export function objectSheetHref(projectId: string, planFileId: string, page = 1) {
  return `/dashboard/affaires/${projectId}/takeoff?${new URLSearchParams({ [OBJECT_SHEET_PARAM]: planFileId, page: String(page) })}`;
}
