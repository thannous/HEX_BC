import { beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { toPreparationIntakeSource } from "@/lib/takeoff/preparation-sources";
import { beforeSendSources } from "./before-send-sources-server";
import { crossCheck } from "./before-send-documents";
import { moneyFor, type Item, type Line } from "./lines";

const mocks = vi.hoisted(() => ({
  access: vi.fn(), coverage: vi.fn(), doc: vi.fn(), reference: vi.fn(), copy: vi.fn(), intake: vi.fn(),
  register: vi.fn(), dpgf: vi.fn(), mapped: vi.fn(),
  selection: vi.fn(), table: vi.fn(), takeoff: vi.fn(),
}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: mocks.access }));
vi.mock("@/lib/assistant/affaire-reading-server", () => ({ loadAffaireDocument: mocks.doc }));
vi.mock("@/lib/estimates/source-reference-review", () => ({ readSourceReferenceReview: mocks.reference }));
vi.mock("@/lib/estimates/source-reference-orchestration", () => ({ readSourceReferenceContent: mocks.copy }));
vi.mock("@/lib/estimates/source-coverage-server", () => ({ readSourceCoverage: mocks.coverage }));
vi.mock("@/lib/takeoff/preparation-repository", () => ({
  readPreparationIntakeDocuments: mocks.intake,
}));
vi.mock("@/lib/affaires/register-read-server", () => ({ fetchAffaireRegisterPage: mocks.register }));
vi.mock("./before-send-dpgf-server", () => ({ reviewDpgfHead: mocks.dpgf, reviewDpgfRows: mocks.mapped }));
vi.mock("./plans-server", () => ({ reviewPlanSelection: mocks.selection }));
vi.mock("@/lib/takeoff/item-table-server", () => ({ readAffaireItemTable: mocks.table }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: mocks.takeoff }));

const member = { tenantId: "t", userId: "m", supabase: {} };
const copy = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const source = { referenceRevision: 1, activeCopyId: copy, requirements: [] };
const addendum = { id: "00000000-0000-4000-8000-000000000033", file_name: "Additif C.txt", revision: "C",
  mime_type: "text/plain", document_kind: "annexes", size_bytes: 300, storage_path: "p", updated_at: "2026-03-01T10:00:00Z" };
const imported = { id: "import", filename: "Prix.xlsx", status: "completed", created_at: "2026-07-14", row_count: 1, documentId: null };
const signal = new AbortController().signal;
const read = (local = true) => beforeSendSources("projet", "devis", [], signal, local);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.access.mockResolvedValue({ project: { id: "projet" }, context: member });
  mocks.coverage.mockResolvedValue({ activeCopyId: null, referenceRevision: 0, requirements: [] });
  mocks.register.mockResolvedValue({ items: [], nextCursor: null });
  mocks.intake.mockResolvedValue([]);
  mocks.dpgf.mockResolvedValue({ source: null, mapping: null, candidates: [] });
  mocks.takeoff.mockResolvedValue(member);
  mocks.selection.mockResolvedValue({ selected: [], usable: [], versions: [], confirmed: [], revision: 1 });
  mocks.table.mockResolvedValue({ list: null, projectId: "projet", page: { lines: [], offset: 0, total: 0 } });
  mocks.reference.mockResolvedValue({ projectId: "projet", revision: 1, activeReference: { copyId: copy, fileName: "CCTP B.pdf" } });
});

describe("Lectures avant envoi", () => {
  it("retrouve une prescription absente et une exclusion dans un PDF réel et lit un additif à son indice", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("Hors lot : robinetterie de jardin.");
    pdf.addPage().drawText("Le titulaire devra prevoir un disconnecteur.");
    mocks.coverage.mockResolvedValue(source);
    mocks.copy.mockResolvedValue({ bytes: await pdf.save() });
    mocks.intake.mockResolvedValue([addendum]);
    mocks.doc.mockResolvedValue({ mimeType: "text/plain", bytes: new TextEncoder().encode("Ajouter une purge en toiture.") });
    const data = await read();
    expect(data.pieces.join(" ")).toMatch(/CCTP B.pdf.*2 page.*Additif C.txt.*indice C/);
    const line = { id: "a", item_type: "line", title: "Purge en toiture", unit_code: "u" } as Item;
    crossCheck(data, [line], [{ id: "a", name: line.title, priced: true, status: "priced" } as Line], "", moneyFor("EUR"));
    expect(data.cards.filter(c => c.niveau === "alerte")).toEqual([expect.objectContaining({
      titre: expect.stringContaining("disconnecteur"), page: 2, copie: copy,
    })]);
    expect(data.cards.find(c => c.page === 1)).toMatchObject({ niveau: "info", copie: copy });
    expect(mocks.doc).toHaveBeenCalledWith(expect.objectContaining({ projectId: "projet", documentId: addendum.id }));
  });

  it("utilise les liens disponibles et la page de la copie active sans transmettre les pièces à l’agent", async () => {
    const entry = { id: "ex", revision: 1, technicalRevision: 1, validity: "current", treatment: "excluded", completeness: "complete",
      expectedService: "Calorifuge", prescription: "Calorifuge du réseau secondaire" };
    const detail = { ...entry, links: [{ kind: "line", id: "l", itemId: "ligne" }], targets: [{ linkId: "l", state: "available" }],
      citations: [{ copyId: "ancienne", page: 1, canOpen: true }, { copyId: copy, page: 7, canOpen: true }] };
    mocks.coverage.mockResolvedValue({ ...source, requirements: [entry], selectedRequirement: detail });
    const safe = await read(false);
    expect(safe.demands[0].access).toEqual({ exigence: "ex" });
    for (const mock of [mocks.doc, mocks.reference, mocks.table, mocks.mapped, mocks.intake, mocks.register]) expect(mock).not.toHaveBeenCalled();
    const local = await read();
    expect(local.demands[0]).toMatchObject({ treatment: "excluded", targets: ["ligne"], access: { exigence: "ex", page: 7, copie: copy } });
    expect(local.notes.join(" ")).toMatch(/CCTP B.pdf.*illisible/);
  });

  it("distingue l’import exploitable d’une pièce manquante, même si le métré est indisponible", async () => {
    mocks.dpgf.mockResolvedValue({ source: imported, mapping: { status: "validated", id: "m" }, candidates: [imported] });
    mocks.mapped.mockResolvedValue([{ id: "r", payload: { mapped_row: { designation: "Clapet", unit: "u", quantity: 3 } } }]);
    mocks.table.mockRejectedValue(new Error("erreur interne privée"));
    const data = await read();
    expect(data.demands[0]).toMatchObject({ kind: "DPGF", title: "Clapet", quantity: 3 });
    expect(data.coverage.dpgf?.status).toBe("partial");
    expect(data.notes.join(" ")).toMatch(/Postes du métré.*CCTP absent/);
    expect(JSON.stringify(data)).not.toContain("privée");
    expect(mocks.dpgf).toHaveBeenCalledWith({ context: member, project: { id: "projet" } }, undefined);
  });

  it("n’élit jamais un import ambigu et refuse le remplacement du mapping pendant la revue", async () => {
    mocks.dpgf.mockResolvedValue({ candidates: [imported, { ...imported, id: "autre" }], source: null });
    expect((await read()).notes.join(" ")).toContain("Plusieurs DPGF");
    expect(mocks.mapped).not.toHaveBeenCalled();
    mocks.dpgf.mockResolvedValueOnce({ candidates: [], source: null });
    await expect(read()).rejects.toThrow("changé");
  });

  it("refuse un changement de pièce, de préparation ou de référence pendant la revue", async () => {
    mocks.intake.mockResolvedValueOnce([]).mockResolvedValueOnce([addendum]);
    await expect(read()).rejects.toThrow("changé");
    mocks.selection.mockResolvedValueOnce({ selected: [], usable: [], versions: [], confirmed: [], revision: 2 });
    await expect(read()).rejects.toThrow("changé");
    mocks.selection.mockResolvedValueOnce({ selected: [], usable: [], versions: [["plan", "abc"]], confirmed: [], revision: 1 });
    await expect(read()).rejects.toThrow("changé");
    mocks.coverage.mockResolvedValueOnce(source);
    await expect(read()).rejects.toThrow("changé");
  });

  it("refuse un texte remplacé sous le même identifiant depuis sa confirmation", async () => {
    const cctp = { ...addendum, file_name: "CCTP.txt", document_kind: "cctp" };
    const confirmed = { ...toPreparationIntakeSource(cctp), active: true, confirmed: true, content_hash: "a".repeat(64) };
    mocks.selection.mockResolvedValue({ selected: [], usable: [], versions: [], confirmed: [confirmed], revision: 1 });
    mocks.intake.mockResolvedValue([cctp]);
    mocks.doc.mockResolvedValue({ mimeType: "text/plain", bytes: new TextEncoder().encode("Prévoir un robinet.") });
    await expect(read()).rejects.toThrow("changé");
  });

  it("invalide une saisie de métré modifiée sans changement de liste", async () => {
    const table = (quantity: number) => ({ projectId: "projet", list: { revisionId: "l", revision: 1 },
      page: { offset: 0, total: 1, lines: [{ itemId: "poste", label: "Tube", position: 1, decision: "entered",
        coverage: { expected: 0, answered: 0 }, wholeEntry: { included: true, quantity, unit: "m" },
        retained: { quantity, unit: "m", partial: false }, readings: [] }] } });
    mocks.table.mockResolvedValueOnce(table(8)).mockResolvedValue(table(12));
    await expect(read()).rejects.toThrow("changé");
  });

  it("recoupe les décisions du registre, y compris au-delà de la première page", async () => {
    const first = { id: "1", status: "open", updatedAt: "2026-03-01T10:00:00Z", revalidationRequest: { status: "required" } };
    const second = { ...first, id: "2", text: "Décision corrigée" };
    mocks.register.mockResolvedValueOnce({ items: [first], nextCursor: "suite" })
      .mockResolvedValueOnce({ items: [second], nextCursor: null })
      .mockResolvedValueOnce({ items: [first], nextCursor: null });
    await expect(read()).rejects.toThrow("changé");
    expect(mocks.register).toHaveBeenNthCalledWith(2, expect.objectContaining({ cursor: { id: "1", updatedAt: first.updatedAt } }));
  });

  it("refuse avant toute lecture de pièce si le projet est inaccessible", async () => {
    mocks.access.mockRejectedValue(new Error("refus"));
    await expect(read()).rejects.toThrow("refus");
    expect(mocks.intake).not.toHaveBeenCalled();
    expect(mocks.doc).not.toHaveBeenCalled();
    expect(mocks.coverage).not.toHaveBeenCalled();
  });
});

it("distingue la pièce choisie, les imports écartés et les sources non lues sans se fier au nom", async () => {
  const deposit = ["1", "2"].map(n => ({ ...addendum, id: "piece-" + n, document_kind: "dpgf",
    file_name: "Lot.xlsx", revision: n }));
  const candidates = deposit.map(d => ({ ...imported, id: "import-" + d.revision, filename: d.file_name, documentId: d.id }));
  const [first, chosen] = candidates;
  mocks.intake.mockResolvedValue(deposit);
  mocks.dpgf.mockResolvedValue({ candidates, source: null, mapping: null });
  const uncertain = await read();
  expect(uncertain.coverage.unread).toHaveLength(2);
  expect(mocks.mapped).not.toHaveBeenCalled();
  const head = { candidates, source: chosen, mapping: { status: "validated" } };
  mocks.dpgf.mockResolvedValue(head);
  mocks.mapped.mockResolvedValue([{ id: "r", payload: { row_index: 2,
    raw_row: { _timax_provenance: { source_document_id: chosen.documentId, source_page: 4, table_index: 1 } },
    mapped_row: { designation: "Purgeur", unit: "u", quantity: 3 } } }]);
  const chosenReview = () => beforeSendSources("projet", "devis", [], signal, true, chosen.id);
  const selected = await chosenReview();
  expect(mocks.mapped).toHaveBeenLastCalledWith(expect.anything(), head, chosen.documentId);
  expect(selected.demands[0]).toMatchObject({ title: "Purgeur", quantity: 3, access: { piece: chosen.documentId, page: 4 } });
  expect(selected.coverage.dpgf).toMatchObject({ selected: chosen.id, status: "compared" });
  expect(selected.coverage.excluded.join(" ")).toContain("Lot.xlsx · indice 1");
  expect(selected.pieces.join(" ")).toContain("Lot.xlsx · indice 2");
  mocks.mapped.mockResolvedValue(null);
  const incomplete = await chosenReview();
  expect(incomplete.coverage.dpgf).toMatchObject({ status: "unread", reason: expect.stringContaining("incomplet") });
  expect(incomplete.pieces).toEqual([]);
  expect(incomplete.demands).toEqual([]);
  mocks.dpgf.mockResolvedValue({ candidates: [first], source: null, mapping: null });
  const removed = await chosenReview();
  expect(removed.coverage.dpgf?.selected).toBeUndefined();
  expect(removed.notes.join(" ")).toContain("DPGF choisie est indisponible");
  expect(mocks.mapped).toHaveBeenCalledTimes(2);
});

it("n’attribue jamais un import à une pièce dont la provenance diffère, même sur choix manuel", async () => {
  const source = { ...imported, documentId: "autre" };
  mocks.intake.mockResolvedValue([{ ...addendum, document_kind: "dpgf", file_name: source.filename }]);
  mocks.dpgf.mockResolvedValue({ candidates: [source], source, mapping: { status: "validated" } });
  const data = await beforeSendSources("projet", "devis", [], signal, true, source.id);
  expect(data.coverage.dpgf?.status).toBe("unread");
  expect(data.notes.join(" ")).toContain("pièce d’origine");
  expect(mocks.mapped).not.toHaveBeenCalled();
});

it("permet de retenir un original sans import et le laisse non lu, sans se rabattre sur un homonyme", async () => {
  const original = { ...addendum, document_kind: "dpgf", file_name: "Lot.xlsx" };
  mocks.intake.mockResolvedValue([original]);
  const source = { ...imported, filename: original.file_name };
  mocks.dpgf.mockResolvedValue({ candidates: [source], source, mapping: { status: "validated" } });
  const ambiguous = await read();
  expect(ambiguous.coverage.dpgf?.selected).toBeUndefined();
  const reference = "document:" + original.id;
  const data = await beforeSendSources("projet", "devis", [], signal, true, reference);
  expect(data.coverage.dpgf).toMatchObject({ selected: reference, status: "unread", explicit: true });
  expect(data.coverage.unread[0]).toMatch(/Lot.xlsx.*sans import/);
  expect(data.coverage.excluded[0]).toContain("import du");
  expect(data.notes.join(" ")).toContain("Impossible de rapprocher");
  expect(data.demands).toEqual([]);
  expect(mocks.mapped).not.toHaveBeenCalled();
});
