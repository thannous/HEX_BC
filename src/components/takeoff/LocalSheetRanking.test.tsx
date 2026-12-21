import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { desktopReadTools } from "@/lib/webmcp/desktop-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { LocalSheetRanking } from "./LocalSheetRanking";

const local = vi.hoisted(() => vi.fn());
const dock = vi.hoisted(() => ({ webMcp: false }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-preparation", () => ({ rankTakeoffSheetsAction: local }));
vi.mock("@/components/assistant/dock-context", () => ({ useDashboardAssistant: () => dock }));

const plan: TakeoffPreparationSource = {
  document_id: "file-a", document_name: "Plans fictifs.pdf", kind: "plan", revision: "A", source_version: "v1",
  pages: [2], active: true, confirmed: true, plan_set_id: "set-a", file_path: "tenant/set/file.pdf",
  page_count: 60, logical_document_id: null, content_hash: null, source_updated_at: null, mime_type: "application/pdf", page_triage: null,
};
const name = "lire_classement_feuilles";
const declared = () => desktopReadTools().find(tool => tool.name === name);
const signal = new AbortController().signal;
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "modelContext");
  local.mockReset();
  dock.webMcp = false;
});

it("offers the visible ranking only after an enabled member opens it and respects the current lot and pagination", async () => {
  let browser: WebMcpTool | undefined;
  Object.defineProperty(document, "modelContext", { configurable: true, value: {
    async registerTool(tool: WebMcpTool) { browser = tool; },
  } });
  const sheets = Array.from({ length: 60 }, (_, i) => ({
    page: i + 1, type: "reseau", trades: ["CVC"], specialties: [i === 1 ? "Ventilation" : "Chauffage"],
    basis: "title", uncertain: i === 1, reviewReason: i === 1 ? "Lecture partielle" : undefined,
  }));
  local.mockResolvedValueOnce({ ok: true, data: { sheets, error: null } })
    .mockResolvedValueOnce({ ok: true, data: { sheets: [{ page: 1, trades: [], type: null, basis: "none", uncertain: true }], error: null } });
  const retain = vi.fn();
  const sources = [plan, { ...plan, document_id: "file-b", document_name: "Scan.pdf", page_count: 1, pages: [] }];
  const view = <LocalSheetRanking projectId="p" disabled={false} retain={retain} sources={sources} />;
  dock.webMcp = true;
  render(view);
  expect(browser).toBeUndefined();
  await userEvent.click(screen.getByRole("button", { name: "Classer sans IA" }));
  const list = await screen.findByRole("list");
  expect(browser?.name).toBe(name);
  expect(browser?.annotations).toEqual({ readOnlyHint: true, untrustedContentHint: true });
  const agent = declared()!;
  const first = await agent.execute({}, { signal });
  expect(first).toMatchObject({ debut: 0, total: 61, classementPartiel: false, feuilles: { length: 60 } });
  expect(JSON.stringify(first)).not.toMatch(/Scan\.pdf|file-a|tenant\/set/);
  await userEvent.selectOptions(screen.getByRole("combobox"), "Ventilation");
  expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent(/Page 2.*Lecture partielle.*Ventilation/);
  expect(await browser!.execute({}, { signal })).toMatchObject({
    lotPrioritaire: "Ventilation", feuilles: { 0: { page: 2, cochee: true, aVerifier: true, motif: "Lecture partielle", specialites: ["Ventilation"] } },
  });
  await userEvent.selectOptions(screen.getByRole("combobox"), "");
  await userEvent.click(screen.getByRole("button", { name: "Suivantes" }));
  expect(await agent.execute({}, { signal })).toMatchObject({ debut: 60, feuilles: [{ plan: "Scan.pdf", aVerifier: true }] });
  expect(await agent.execute({ documentId: "file-b" }, { signal })).toHaveProperty("erreur");
  expect(await agent.execute({}, { signal: AbortSignal.abort() })).toHaveProperty("erreur");
  screen.getByRole("list").hidden = true;
  expect(await agent.execute({}, { signal })).toHaveProperty("erreur");
  await userEvent.click(screen.getByRole("button", { name: "Masquer le classement" }));
  expect(declared()).toBeUndefined();
  expect(await agent.execute({}, { signal })).toHaveProperty("erreur");
  expect(local).toHaveBeenCalledTimes(2);
  expect(retain).not.toHaveBeenCalled();
});

it("keeps the ranking local when WebMCP is disabled", async () => {
  local.mockResolvedValue({ ok: true, data: { sheets: [{ page: 1, type: null, trades: [], uncertain: true, basis: "none" }], error: null } });
  render(<LocalSheetRanking projectId="p" disabled={false} retain={vi.fn()} sources={[{ ...plan, page_count: 1, pages: [] }]} />);
  await userEvent.click(screen.getByRole("button", { name: "Classer sans IA" }));
  expect(await screen.findByRole("list")).toHaveTextContent("À vérifier");
  expect(declared()).toBeUndefined();
});
