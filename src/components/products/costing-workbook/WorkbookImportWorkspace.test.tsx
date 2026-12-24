import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CatalogueImportBatch, CatalogueImportBatchPage } from "@/lib/catalogue/import-review-contract";

vi.mock("@/lib/auth/user-context", () => ({
  useOptionalUserContext: () => ({ profile: { id: "20000000-0000-4000-8000-000000000001", tenant_role: "admin" } }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard/products/import-workbook", useSearchParams: () => new URLSearchParams() }));
vi.mock("swr", () => ({ useSWRConfig: () => ({ mutate: vi.fn(() => Promise.resolve()) }) }));

import WorkbookImportWorkspace from "./WorkbookImportWorkspace";

/**
 * The import screen does not move under the office's click (#738).
 *  1. The recent imports, read after the screen is drawn, push the tabs or the file picker down: a click on
 *     « Références fournisseur » as the list arrives is lost, and the file is read as articles.
 *  2. A list that cannot be read, or that takes long, keeps the screen from being used.
 */

const TITLE = "Importer des articles depuis Excel";
const LIST = "/api/catalogue/import-batches";
const BATCH: CatalogueImportBatch = {
  id: "b0000000-0000-4000-8000-000000000001", kind: "workbook_articles", source_name: "bible-fictive.xlsm",
  created_at: "2026-11-25T10:00:00.000Z", undo_started_at: null, undone_at: null, total: 12, open: 10, can_undo: true,
  template: null,
};

let answerList: (answer: Response | Error) => void;

function respond(data: CatalogueImportBatchPage) {
  return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { "content-type": "application/json" } });
}

const importPage = () => within(screen.getByRole("region", { name: TITLE }));
const referencesTab = () => importPage().queryByRole("tab", { name: "Références fournisseur" });

describe("WorkbookImportWorkspace, before any file", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input) => {
      if (String(input) !== LIST) throw new Error(`Unexpected request to ${String(input)}.`);
      return new Promise<Response>((resolve, reject) => {
        answerList = (answer) => (answer instanceof Error ? reject(answer) : resolve(answer));
      });
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("offers the tabs and the file picker before the recent imports are read, and lists these under them (1, 2)", async () => {
    const user = userEvent.setup();
    render(<WorkbookImportWorkspace />);
    expect(importPage().getByRole("button", { name: "Choisir un fichier Excel" })).toBeEnabled();
    const tab = referencesTab()!;

    await act(async () => answerList(respond({ items: [BATCH], next_cursor: null })));
    const list = await screen.findByRole("list", { name: "Imports récents" });
    expect(tab.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(tab);
    expect(tab).toHaveAttribute("aria-selected", "true");
  });

  it("stays usable with the failure when the list cannot be read (2)", async () => {
    render(<WorkbookImportWorkspace />);
    await act(async () => answerList(new Error("offline")));
    expect(referencesTab()).toBeVisible();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeVisible();
  });
});
