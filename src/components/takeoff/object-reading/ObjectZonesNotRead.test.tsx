import { act, cleanup, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";

const fetchSheetReading = vi.hoisted(() => vi.fn());
const layers = vi.hoisted(() => ({ value: null as { sheet: { planLogicalId: string; planContentSha256: string; planFileId: string | null; page: number } } | null }));
vi.mock("next/navigation", () => ({ useParams: () => ({ projectId: "affaire" }) }));
vi.mock("@/lib/takeoff/object-reading/client", () => ({ fetchSheetReading }));
vi.mock("@/components/takeoff/plan-layers/PlanLayersScope", () => ({ usePlanLayers: () => layers.value }));

import { ObjectZonesNotRead } from "./ObjectZonesNotRead";

const SHEET = { sheet: { planLogicalId: "plan", planContentSha256: "empreinte", planFileId: "copie", page: 2 } };
const zones = (...states: string[]) => states.map((state, tile) => ({ tile, state }));
async function shown(reading: object | null) {
  fetchSheetReading.mockResolvedValue(reading);
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ObjectZonesNotRead itemId="poste" /></SWRConfig>);
  await act(async () => undefined);
}
afterEach(() => { cleanup(); vi.clearAllMocks(); layers.value = SHEET; });

it("dit à un poste que sa feuille n’est pas toute lue, même quand rien n’y a été vu pour lui, jusqu’au comptage où la relire", async () => {
  layers.value = SHEET;
  await shown({ state: "stopped", tiles: zones("read", "blank", "waiting"), kinds: [{ key: "wc", itemId: "autre", objects: 3 }, { key: "lavabo", itemId: "poste", objects: 0 }] });
  expect(screen.getByRole("link", { name: "Feuille lue en partie" })).toHaveAttribute("href", "/dashboard/affaires/affaire/takeoff?objets=copie&page=2");
  expect(fetchSheetReading).toHaveBeenCalledExactlyOnceWith("affaire", { sha256: "empreinte", page: 2 });
});

const FED = [{ key: "lavabo", itemId: "poste", objects: 2 }];
it.each([
  ["toute la feuille est lue", { state: "done", tiles: zones("read", "blank"), kinds: FED }],
  ["la lecture court encore", { state: "reading", tiles: zones("read", "waiting"), kinds: FED }],
  ["aucune sorte de cette lecture ne va à ce poste", { state: "done", tiles: zones("read", "unread"), kinds: [{ key: "wc", itemId: null, objects: 2 }] }],
  ["aucune lecture n’est connue", null],
])("ne dit rien quand %s", async (_when, reading) => {
  await shown(reading);
  expect(screen.queryByRole("link")).toBeNull();
});
