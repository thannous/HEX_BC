import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readSelectedEstimateLineFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { useEstimateAssistantSelection } from "@/components/estimates/hooks/useEstimateAssistantTools";
import { useGridNavigation } from "@/hooks/useGridNavigation";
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

function Editor() {
  const [checked, setChecked] = useState<string[]>([]);
  const navigation = useGridNavigation({ rows });
  useEstimateAssistantSelection({
    versionId, navigation, selectedLineIdList: checked, itemById, itemByClientKey: itemById, visibleLineIds,
  });
  return <div role="grid">{items.map((item) => (
    <div key={item.id} role="row">
      <div {...navigation.getCellProps({ rowId: item.id, columnKey: "quantity" })}>
        {item.title}
        <input type="checkbox" aria-label={`Sélectionner ${item.title}`} checked={checked.includes(item.id)}
          onChange={({ target }) => setChecked(target.checked ? [...checked, item.id] : checked.filter((id) => id !== item.id))} />
      </div>
    </div>
  ))}</div>;
}

function openEditor() {
  return render(<DashboardAssistantWorkspace {...owner}><Editor /></DashboardAssistantWorkspace>);
}

const declaredNames = () => [...declared.keys()].filter((name) => name === lineTool || name === cctpTool).sort();
const cell = (item: EstimateItem) => screen.getByText(item.title, { exact: true });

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
});

it("offers the line read only with one checked row and withdraws it when the selection shrinks or grows", async () => {
  openEditor();
  const checkbox = (item: EstimateItem) => screen.getByRole("checkbox", { name: `Sélectionner ${item.title}` });
  await waitFor(() => expect(declaredNames()).toEqual([cctpTool]));
  act(() => checkbox(first).focus());

  for (const [item, expected] of [
    [first, [lineTool, cctpTool]], [second, [cctpTool]], [first, [lineTool, cctpTool]], [second, [cctpTool]],
  ] as const) {
    fireEvent.click(checkbox(item));
    await waitFor(() => expect(declaredNames()).toEqual(expected));
  }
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

it("refuses the pending read of A after B is selected and reads B on retry", async () => {
  const read = vi.mocked(readSelectedEstimateLineFromPage);
  const firstAnswer = Promise.withResolvers<Awaited<ReturnType<typeof readSelectedEstimateLineFromPage>>>();
  const detail = (line: EstimateItem, total: string) => ({
    id: line.id, designation: line.title, section: "", quantite: 1, unite: "u", statut: "Chiffrée", taux_tva: null,
    restriction: "Vue document", calcul: { pu_ht: total, total_ht: total },
    devis: { id: versionId, titre: "Devis de test", version: "V1", statut: "draft", moteur_de_calcul: 3, devise: "EUR" as const, montants: "Montants enregistrés" },
  });
  read.mockReturnValueOnce(firstAnswer.promise).mockResolvedValueOnce({ ok: true, data: detail(second, "40,00 €") });
  openEditor();
  fireEvent.mouseDown(cell(first));
  await waitFor(() => expect(declaredNames()).toEqual([lineTool, cctpTool]));
  const execute = () => declared.get(lineTool)!.execute({}, { signal: new AbortController().signal });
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
