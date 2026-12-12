import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { annotationRevisionSchema, annotationViewSchema, type AnnotationCommand, type AnnotationSheet } from "./contracts";

export function annotationClient(projectId: string, sheet: AnnotationSheet) {
  const base = `/api/affaires/${encodeURIComponent(projectId)}/takeoff/plan-annotations`;
  const query = new URLSearchParams({ ...sheet, page: String(sheet.page) });
  return {
    read: () => callTakeoffApi(`${base}?${query}`, { cache: "no-store" }, annotationViewSchema,
      "Impossible de charger les annotations.", TAKEOFF_READ_REQUEST_TIMEOUT_MS),
    save: (input: Omit<AnnotationCommand, "sheet">) => callTakeoffApi(base, {
      method: "POST", cache: "no-store", body: JSON.stringify({ sheet, ...input }),
    }, annotationRevisionSchema, "Impossible d’enregistrer les annotations.", TAKEOFF_WRITE_REQUEST_TIMEOUT_MS),
  };
}
