import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readAssistantCctpFromPage, readSelectedEstimateLineFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { EstimateEditorRow } from "@/components/estimates/components/EstimateEditorRow";
import { EstimateEditorRowActionsProvider } from "@/components/estimates/context/EstimateEditorRowActionsContext";
import { EstimateSpreadsheetProvider } from "@/components/estimates/context/EstimateSpreadsheetContext";
import { useEstimateAssistantSelection } from "@/components/estimates/hooks/useEstimateAssistantTools";
import { useGridNavigation } from "@/hooks/useGridNavigation";
import { useMultiSelect } from "@/hooks/useMultiSelect";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import type { Database } from "@/types/database";

import DashboardAssistantWorkspace from "./DashboardAssistantWorkspace";

const versionId = "1b0f0000-0000-4000-8000-000000000001";
const pathname = `/dashboard/estimates/${versionId}/edit`;
const owner = { userId: "fixture-user", tenantId: "fixture-tenant" };
const first = { id: "1b0f0000-0000-4000-8000-000000000002", title: "Support", item_type: "line" } as EstimateItem;
const second = { id: "1b0f0000-0000-4000-8000-000000000003", title: "Repère", item_type: "line" } as EstimateItem;
type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];
const items = [first, second];
const itemById = new Map(items.map((item) => [item.id, item]));
const rows = items.map((item) => ({ rowId: item.id, columnKeys: ["quantity"] }));
const visibleLineIds = new Set(itemById.keys());
const visibleIds = [...visibleLineIds];
const lineTool = "lire_ligne_selectionnee";
const cctpTool = "revoir_exigences_cctp";
const declared = new Map<string, WebMcpTool>();

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/app/dashboard/_actions/assistant", () => ({
  loadAssistantAiOptions: vi.fn(async () => ({ ok: false, message: "Aucune source IA configurée." })),
}));
vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({
  correctAssistantMaterialFromPage: vi.fn(),
  prepareAssistantMaterialFromPage: vi.fn(),
  readAssistantCctpFromPage: vi.fn(),
  readEstimateSendBlockersFromPage: vi.fn(),
  readSelectedEstimateLineFromPage: vi.fn(),
}));
vi.mock("./AssistantCctpReview", () => ({ default: () => <div role="dialog" aria-label="Revue du CCTP" /> }));

function Editor({ isReadOnly }: { isReadOnly: boolean }) {
  const { selectedIds: checked, handleItemSelection } = useMultiSelect({ visibleIds });
  const navigation = useGridNavigation({ rows, disabled: isReadOnly });
  useEstimateAssistantSelection({
    versionId, navigation, selectedLineIdList: checked, itemById, itemByClientKey: itemById, visibleLineIds,
  });
  const idle = () => undefined;
  return <EstimateSpreadsheetProvider navigation={navigation}>
    <EstimateEditorRowActionsProvider value={{
      onLineSelectionInteraction: handleItemSelection, onDeleteItem: idle, onOpenSupplierComparisonPanel: idle,
      onOpenArticle: idle, onAssociateArticle: idle, onOpenSupplierComparisonContextMenu: idle, onOpenSectionContextMenu: idle,
      onPatchItem: idle, onUnitChange: idle, onUnitCommit: idle, onAddLine: idle, onAddSection: idle,
      onConvertLineToSection: idle, onToggleOutlierDismiss: idle,
    }}>
      <div role="grid">{items.map((item) => <EstimateEditorRow key={item.id}
        item={item} versionId={versionId} estimateCurrency="EUR" depth={0} unitValue="u" supplyTypeValue=""
        qualityFlags={item === first ? ["missing_quantity"] : []} detectedOutlierFlags={[]} dismissedOutlierFlags={[]} supplyTypeById={new Map()} laborRoles={[]}
        isLineSelected={checked.includes(item.id)} hasSupplierComparisonMismatch={false} sectionTotals={null}
        isDragDisabled isOutlierActionPending={false} isReadOnly={isReadOnly} hideEditingActions={false} isLaborSplitEnabled={false}
        visibleColumns={new Set(["marge"])}
      />)}</div>
    </EstimateEditorRowActionsProvider>
  </EstimateSpreadsheetProvider>;
}

function workspace(isReadOnly = false) {
  return <DashboardAssistantWorkspace {...owner}><button>Hors grille</button><Editor isReadOnly={isReadOnly} /></DashboardAssistantWorkspace>;
}

function openEditor() {
  return render(workspace());
}

const declaredNames = () => [...declared.keys()].filter((name) => name === lineTool || name === cctpTool).sort();
const cell = (item: EstimateItem) => screen.getByRole("grid").querySelector<HTMLElement>(`[data-cell-id="${item.id}::quantity"]`)!;
const checkbox = (item: EstimateItem) => screen.getByRole("checkbox", { name: `Sélectionner la ligne ${item.title}` });

const detail = (line: EstimateItem, total: string) => ({
  id: line.id, designation: line.title, section: "", quantite: 1, unite: "u", statut: "Chiffrée", taux_tva: null,
  restriction: "Vue document", calcul: { pu_ht: total, total_ht: total },
  devis: { id: versionId, titre: "Devis de test", version: "V1", statut: "draft", moteur_de_calcul: 3, devise: "EUR" as const, montants: "Montants enregistrés" },
});

beforeEach(() => {
  window.history.replaceState(null, "", pathname);
  Object.defineProperty(document, "modelContext", { configurable: true, value: {
    async registerTool(tool: WebMcpTool, { signal }: { signal: AbortSignal }) {
      declared.set(tool.name, tool);
      signal.addEventListener("abort", () => {
        if (declared.get(tool.name) === tool) declared.delete(tool.name);
      }, { once: true });
    },
  } });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "modelContext");
  declared.clear();
  vi.resetAllMocks();
  // The reset empties the setup's `matchMedia` too, which the assistant reads for its width: a wide window again.
  vi.stubGlobal("matchMedia", (media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} }));
});

it("offers the line read only with one checked row and withdraws it when the selection shrinks or grows", async () => {
  openEditor();
  await waitFor(() => expect(cell(first)).toHaveFocus());
  await waitFor(() => expect(declaredNames()).toEqual([cctpTool]));
  act(() => checkbox(first).focus());

  for (const [item, expected] of [
    [first, [lineTool, cctpTool]], [second, [cctpTool]], [first, [lineTool, cctpTool]], [second, [cctpTool]],
  ] as const) {
    fireEvent.click(checkbox(item));
    await waitFor(() => expect(declaredNames()).toEqual(expected));
  }

  act(() => cell(second).focus());
  expect(cell(second)).toHaveFocus();
  await waitFor(() => expect(declaredNames()).toEqual([cctpTool]));
  fireEvent.keyDown(cell(second), { key: "ArrowUp" });
  expect(cell(first)).toHaveFocus();
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));
});

it("preserves selection at a keyboard boundary and lets Tab leave the grid", async () => {
  openEditor();
  await waitFor(() => expect(cell(first)).toHaveFocus());
  await waitFor(() => expect(declaredNames()).toEqual([cctpTool]));

  for (const [line, key, shiftKey] of [
    [first, "Tab", true], [second, "Tab", false], [first, "ArrowUp", false], [first, "ArrowUp", true],
  ] as const) {
    act(() => cell(line).focus());
    expect(fireEvent.keyDown(cell(line), { key, shiftKey })).toBe(key === "Tab");
    expect(declaredNames()).toEqual([cctpTool]);
  }

  fireEvent.keyDown(cell(first), { key: "F2" });
  const editor = screen.getByLabelText(`Quantité pour ${first.title}`);
  expect(editor).toHaveFocus();
  fireEvent.keyDown(editor, { key: "Tab", shiftKey: true });
  expect(cell(first)).toHaveFocus();
  expect(declaredNames()).toEqual([cctpTool]);

  fireEvent.mouseDown(cell(first));
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));
  expect(fireEvent.keyDown(cell(first), { key: "Tab", shiftKey: true })).toBe(true);
  expect(declaredNames()).toEqual([lineTool, cctpTool]);
});

it.each(["quantity", "marge"])("keeps keyboard focus and withdraws the line read when a modifier click unchecks the last row in %s", async (column) => {
  openEditor();
  fireEvent.mouseDown(cell(first));
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));
  const target = column === "quantity" ? cell(first)
    : cell(first).closest('[role="row"]')!.querySelector('[data-estimate-column="marge"] span')!;

  fireEvent.mouseDown(target, { ctrlKey: true });
  expect(checkbox(first)).toBeChecked();
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));
  fireEvent.mouseDown(target, { metaKey: true });
  expect(checkbox(first)).not.toBeChecked();
  expect(cell(first)).toHaveFocus();
  await waitFor(() => expect(declaredNames()).toEqual([cctpTool]));

  fireEvent.mouseDown(cell(first));
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));
});

it("opens the pending CCTP review when a line is selected and its selection withdrawn", async () => {
  const read = vi.mocked(readAssistantCctpFromPage);
  const result = Promise.withResolvers<Awaited<ReturnType<typeof readAssistantCctpFromPage>>>();
  const report = { items: [], nextAfterId: null, canDecide: true };
  read.mockReturnValueOnce(result.promise);
  openEditor();
  await waitFor(() => expect(cell(first)).toHaveFocus());
  act(() => checkbox(first).focus());
  await waitFor(() => expect(declaredNames()).toEqual([cctpTool]));
  const review = declared.get(cctpTool)!;
  const pending = review.execute({ ouvrirPremiere: true }, { signal: new AbortController().signal });

  fireEvent.click(checkbox(first));
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));
  fireEvent.click(checkbox(first));
  await waitFor(() => expect(declaredNames()).toEqual([cctpTool]));
  await act(async () => result.resolve({ ok: true, data: report }));

  expect(read).toHaveBeenCalledWith(owner, versionId, { ouvrirPremiere: true });
  await expect(pending).resolves.toEqual({ ...report, aperçu_affiché: true });
  expect(declared.get(cctpTool)).toBe(review);
  expect(await screen.findByRole("dialog", { name: "Revue du CCTP" })).toBeVisible();
});

it("offers the line read on a selected cell and withdraws it for a range across rows", async () => {
  openEditor();
  fireEvent.mouseDown(cell(first));
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));

  fireEvent.keyDown(cell(first), { key: "ArrowDown", shiftKey: true });
  await waitFor(() => expect(declaredNames()).toEqual([cctpTool]));
  fireEvent.keyDown(cell(first), { key: "Escape" });
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));
});

it("keeps the line read absent after a press on a cell while the lease is pending", async () => {
  const { rerender } = render(workspace(true));
  await waitFor(() => expect(declaredNames()).toEqual([cctpTool]));
  const quantity = cell(second);

  // jsdom does not apply the browser's default focus after an uncancelled press.
  expect(fireEvent.mouseDown(quantity, { button: 0 })).toBe(true);
  act(() => quantity.focus());
  await act(async () => { rerender(workspace()); });

  expect(quantity).toHaveFocus();
  expect(declaredNames()).toEqual([cctpTool]);
});

it("restores the line read when the lease returns to the cell the member selected", async () => {
  const { rerender } = openEditor();
  const quantity = cell(second);
  fireEvent.mouseDown(quantity, { button: 0 });
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));

  rerender(workspace(true));
  await waitFor(() => expect(declaredNames()).toEqual([cctpTool]));
  rerender(workspace());

  expect(quantity).toHaveFocus();
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));
  vi.mocked(readSelectedEstimateLineFromPage).mockResolvedValueOnce({ ok: true, data: detail(second, "40,00 €") });
  await expect(declared.get(lineTool)!.execute({}, { signal: new AbortController().signal })).resolves.toMatchObject({
    id: second.id, calcul: { total_ht: "40,00 €" },
  });
  expect(readSelectedEstimateLineFromPage).toHaveBeenCalledWith(owner, versionId, second.id);
});

it.each(["before", "during"] as const)("keeps the line read absent when focus leaves %s the lock and a quality badge returns it", async (when) => {
  const { rerender } = openEditor();
  fireEvent.mouseDown(cell(first));
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));
  if (when === "before") act(() => screen.getByRole("button", { name: "Hors grille" }).focus());

  rerender(workspace(true));
  await waitFor(() => expect(declaredNames()).toEqual([cctpTool]));
  if (when === "during") act(() => cell(second).focus());
  fireEvent.click(screen.getByTitle(/Quantité manquante/));
  expect(cell(first)).toHaveFocus();
  await act(async () => { rerender(workspace()); });

  expect(declaredNames()).toEqual([cctpTool]);
});

it("keeps a multi-row range from turning into a line read on unlock", async () => {
  const { rerender } = openEditor();
  fireEvent.mouseDown(cell(first));
  fireEvent.keyDown(cell(first), { key: "ArrowDown", shiftKey: true });
  await act(async () => { rerender(workspace(true)); });
  await act(async () => { rerender(workspace()); });

  expect(cell(first)).toHaveFocus();
  expect(declaredNames()).toEqual([cctpTool]);
});

it("refuses the pending read of A after B is selected and reads B on retry", async () => {
  const read = vi.mocked(readSelectedEstimateLineFromPage);
  const firstAnswer = Promise.withResolvers<Awaited<ReturnType<typeof readSelectedEstimateLineFromPage>>>();
  read.mockReturnValueOnce(firstAnswer.promise).mockResolvedValueOnce({ ok: true, data: detail(second, "40,00 €") });
  openEditor();
  fireEvent.mouseDown(cell(first));
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));
  const execute = () => [...declared.values()].find(tool => /total de vente.*déboursé/i.test(tool.description))!.execute({}, { signal: new AbortController().signal });
  const pending = execute();

  fireEvent.mouseDown(cell(second));
  firstAnswer.resolve({ ok: true, data: detail(first, "37,50 €") });
  expect(read).toHaveBeenNthCalledWith(1, owner, versionId, first.id);
  await expect(pending).resolves.toEqual({
    id: first.id, designation: first.title, erreur: "La sélection a changé. Relisez la ligne sélectionnée.",
  });
  await expect(execute()).resolves.toMatchObject({ id: second.id, designation: second.title, calcul: { total_ht: "40,00 €" } });
  expect(read).toHaveBeenNthCalledWith(2, owner, versionId, second.id);
});
