import { downloadBlob } from "../browser-download";
import type { MetreDxfPage } from "./metre-dxf";

/** Portable, source-bound records opened by the offline desktop MCP and shared with a design office. */
export function exportBookEntry(page: MetreDxfPage, kind: string, data: unknown) {
  const entry = {
    format: "mergeone-metre",
    version: 1,
    kind,
    source: {
      name: page.source_file_name,
      page: page.source_page,
      vectorPageId: page.id,
      planFileId: page.plan_file_id,
      sha256: page.source_sha256 ?? null,
      denominator: page.reading.scale.denominator,
    },
    data,
  };
  downloadBlob(
    new Blob([JSON.stringify(entry, null, 2)], { type: "application/json" }),
    kind + "-p" + page.source_page + ".mergeone.json",
  );
}
