import type { ComparisonFile } from "@/lib/affaires/plan-set-comparison";
import type { ComparisonPdf } from "./PlanRevisionComparison";

export function comparisonPdf(file: Pick<ComparisonFile, "id" | "setId" | "name">): ComparisonPdf {
  const url = `/api/takeoff/plan-sets/${file.setId}/files/${file.id}?include_download_url=1`;
  return {
    url, label: file.name,
    async resolveUrl() {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error("Plan indisponible.");
      const result = await response.json() as { data?: { plan_file?: { download_url?: string | null; file_size_bytes?: number | null } } };
      const signed = result.data?.plan_file?.download_url;
      if (!signed) throw new Error("Plan indisponible.");
      return { url: signed, bytes: result.data?.plan_file?.file_size_bytes ?? null };
    },
  };
}
