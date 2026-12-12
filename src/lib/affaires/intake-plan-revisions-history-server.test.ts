import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AffaireIntakeDocumentRow } from "./intake-rows";

// The PDF reading itself (child process, pdfjs) is covered by intake-plan-revisions-server.test.ts; here each read of
// an older sheet renders the fictional first page set below, and only its download succeeds or fails.
const render = vi.hoisted(() => ({ text: "", timedOut: false }));
vi.mock("@/lib/pdf/page-render-server", () => ({
  renderPdfPages: vi.fn(async () => ({ pageCount: 1, timedOut: render.timedOut,
    pages: [{ regionText: render.text, text: render.text, textItems: [] }] })),
}));

const { withLegacyIntakePlanIdentities } = await import("./intake-plan-revisions-server");

const D1 = "2026-09-12T09:00:00Z", D2 = "2026-11-03T09:00:00Z";
const sheet = (id: string, file_name: string, created_at: string, extracted_metadata: Partial<AffaireIntakeDocumentRow["extracted_metadata"]>) => ({
  id, file_name, created_at, extracted_metadata, document_kind: "plans", upload_status: "uploaded", storage_path: `fiction/${id}.pdf`,
  deletion_token: null, drive_file_id: null, size_bytes: 2_048,
}) as AffaireIntakeDocumentRow;
// « Les Tilleuls »: an older sheet deposited before the index was recorded, and its index B recorded at deposit.
const dossier = (olderId: string, olderName = "Tilleuls colonnes.pdf") => [
  sheet(olderId, olderName, D1, {}),
  sheet(`${olderId}-b`, "Tilleuls colonnes corrigé.pdf", D2, { planRevisionProof: { source: "title_block",
    identity: { number: "plb-200", building: null, level: null, discipline: null, revision: "B" } } }),
];

let downloads: Array<"pdf" | "timeout">;
const download = vi.fn(async () => {
  if (downloads.shift() === "timeout") throw new DOMException("The operation timed out.", "TimeoutError");
  return { data: new Blob(["%PDF fictif"]), error: null };
});
const supabase = { storage: { from: () => ({ download }) } } as never;
const olderIndex = async (documents: AffaireIntakeDocumentRow[]) =>
  (await withLegacyIntakePlanIdentities(supabase, documents))[0].extracted_metadata.planRevisionProof?.identity.revision;

beforeEach(() => {
  download.mockClear();
  Object.assign(render, { text: "N° plan : PLB-200\nIndice : A", timedOut: false });
});

// PLAN-INDICE (runs 47716609334 and 48055870373): each read of the dossier recovered the older sheet's index within a
// second. A read slowed past it came back without the index notice, and the comparison open on it closed.
describe("older sheets read again with the dossier", () => {
  it("keeps the index read from an older sheet's title block when a later read of its PDF fails", async () => {
    const documents = dossier("older-kept");
    downloads = ["pdf", "timeout"];
    expect(await olderIndex(documents)).toBe("A");
    expect(await olderIndex(documents)).toBe("A");
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("shares only a verified index between the API and a fresh page module for the same stored PDF", async () => {
    const documents = dossier("older-route");
    downloads = ["pdf", "timeout"];
    expect(await olderIndex(documents)).toBe("A");
    vi.resetModules();
    const page = await import("./intake-plan-revisions-server");
    const reread = await page.withLegacyIntakePlanIdentities(supabase, documents);
    expect(reread[0].extracted_metadata.planRevisionProof?.identity.revision).toBe("A");
    expect(download).toHaveBeenCalledOnce();
    const replaced = [{ ...documents[0], storage_path: "fiction/another-file.pdf" }, documents[1]];
    const other = await page.withLegacyIntakePlanIdentities(supabase, replaced);
    expect(other[0].extracted_metadata.planRevisionProof).toBeUndefined();
    expect(download).toHaveBeenCalledTimes(2);
  });

  it("invalidates the same path and size across content, generation and ownership changes", async () => {
    const documents = dossier("older-versioned");
    downloads = ["pdf", "timeout", "timeout", "timeout", "timeout"];
    expect(await olderIndex(documents)).toBe("A");
    for (const change of [{ content_sha256: "a".repeat(64) }, { plan_copy_generation: "another-generation" },
      { project_id: "another-project" }, { tenant_id: "another-tenant" }]) {
      expect(await olderIndex([{ ...documents[0], ...change }, documents[1]])).toBeUndefined();
    }
    expect(download).toHaveBeenCalledTimes(5);
  });

  it("keeps an index confirmed while a concurrent download was in flight", async () => {
    const documents = dossier("older-concurrent");
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    download.mockImplementationOnce(async () => { await pending; throw new Error("timeout"); });
    downloads = ["pdf"];
    const late = olderIndex(documents);
    expect(await olderIndex(documents)).toBe("A");
    finish();
    expect(await late).toBe("A");
    expect(download).toHaveBeenCalledTimes(2);
  });

  it("reads an older sheet again after a failed read", async () => {
    const documents = dossier("older-retried");
    downloads = ["timeout", "pdf"];
    expect(await olderIndex(documents)).toBeUndefined();
    expect(await olderIndex(documents)).toBe("A");
    expect(download).toHaveBeenCalledTimes(2);
  });

  it("reads again a title block whose reading the time limit cut short", async () => {
    const documents = dossier("older-cut-short");
    render.timedOut = true;
    downloads = ["pdf", "timeout"];
    expect(await olderIndex(documents)).toBe("A");
    expect(await olderIndex(documents)).toBeUndefined();
    expect(download).toHaveBeenCalledTimes(2);
  });

  it("reads again an index taken from the file name beside the title block's number", async () => {
    const documents = dossier("older-filename-index", "PLB-200_A.pdf");
    render.text = "N° plan : PLB-200";
    downloads = ["pdf", "timeout"];
    expect(await olderIndex(documents)).toBe("A");
    expect(await olderIndex(documents)).toBeUndefined();
    expect(download).toHaveBeenCalledTimes(2);
  });
});
