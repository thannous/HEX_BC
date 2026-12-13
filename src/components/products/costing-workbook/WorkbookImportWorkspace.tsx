"use client";

import { useEffect, useState } from "react";

import { useSearchParams } from "next/navigation";
import { useSWRConfig } from "swr";

import { CostingWorkbookImport } from "@/components/products/CostingWorkbookImport";
import { ImportBatchesPanel, useImportBatches } from "@/components/products/costing-workbook/ImportBatchesPanel";

const CATALOGUE_PATH = "/dashboard/products";
/** How long the tabs and the file picker wait for the recent imports drawn above them, at most. */
const RECENT_IMPORTS_WAIT_MS = 1_500;

export default function WorkbookImportWorkspace({ visible = true }: { visible?: boolean }) {
  const searchParams = useSearchParams();
  const { mutate } = useSWRConfig();
  const [imports, setImports] = useState(0);
  const query = searchParams.toString();
  const [lastQuery, setLastQuery] = useState(query);
  useEffect(() => {
    if (visible) setLastQuery(query);
  }, [query, visible]);
  const catalogueQuery = new URLSearchParams(visible ? query : lastQuery);
  const fileTicket = catalogueQuery.get("file");
  catalogueQuery.delete("file");
  catalogueQuery.delete("product_id");

  const draftsQuery = new URLSearchParams({ catalogue_status: "draft" });
  for (const key of ["size", "sort", "dir"]) {
    const value = catalogueQuery.get(key);
    if (value) draftsQuery.set(key, value);
  }
  const draftsHref = `${CATALOGUE_PATH}?${draftsQuery}`;
  // The catalogue is unmounted here. Clear cached pages so the return loads the new data.
  const clearCataloguePages = async () => {
    await mutate((key) => typeof key === "string" && key.startsWith("/api/catalogue?view=page&"), undefined, { revalidate: false });
  };
  // Held here, not in the panel: the import screen moves the panel once a file is read.
  const batches = useImportBatches({ refreshKey: imports, onChanged: clearCataloguePages });
  // Read once, the list stays on screen: only its first reading can move the screen.
  const listRead = batches.page !== null || batches.loadError !== null;
  const [waitedLong, setWaitedLong] = useState(false);
  useEffect(() => {
    if (listRead) return;
    const timer = setTimeout(() => setWaitedLong(true), RECENT_IMPORTS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [listRead]);

  return (
    <CostingWorkbookImport
      fileTicket={fileTicket}
      catalogueHref={catalogueQuery.size ? `${CATALOGUE_PATH}?${catalogueQuery}` : CATALOGUE_PATH}
      draftsHref={draftsHref}
      visible={visible}
      onImported={clearCataloguePages}
      onImportRecorded={() => setImports((count) => count + 1)}
      recentImportsPending={!listRead && !waitedLong}
      recentImports={(placement) => (
        <ImportBatchesPanel batches={batches} draftsHref={draftsHref} shown={placement === "first" ? 3 : undefined} />
      )}
    />
  );
}
