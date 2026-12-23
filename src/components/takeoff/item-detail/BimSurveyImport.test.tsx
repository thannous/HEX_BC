import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CadOriginalState } from "@/hooks/useCadOriginal";
import { readDxf } from "@/lib/cad/dxf";
import { dxfBytes, insert, layer, line, type DxfFixture } from "@/lib/cad/dxf.test-utils";
import { readIfc } from "@/lib/cad/ifc";
import { networksIfc } from "@/lib/cad/ifc.test-utils";

const { original, addFileToDossier } = vi.hoisted(() => ({ original: { state: { status: "loading" } as unknown, sources: [] as unknown[] }, addFileToDossier: vi.fn() }));
vi.mock("@/hooks/useCadOriginal", () => ({ useCadOriginal: (source: unknown) => { original.sources.push(source); return { state: original.state, retry: vi.fn(), plot: vi.fn() }; } }));
vi.mock("@/lib/affaires/intake-upload-client", () => ({ addFileToDossier }));

import { BimSurveyImport } from "./BimSurveyImport";

const PROJECT = "11111111-1111-4111-8111-111111111111", SURVEY = "a0e44a57-c96d-4c87-9d62-db4d604dc5d0";
const PLAN: DxfFixture = {
  layers: [layer("Tuyau EF Ø25"), layer("Tuyau EC Ø25"), layer("Appareils")],
  blocks: [{ name: "Lavabo", entities: [line("0", 0, 0, 500, 0)] }, { name: "Radiateur", entities: [line("0", 0, 0, 500, 0)] }],
  entities: [line("Tuyau EF Ø25", 0, 0, 6000, 0), line("Tuyau EC Ø25", 0, 900, 4000, 900), insert("Appareils", "Lavabo", 1000, 0), insert("Appareils", "Lavabo", 2000, 0), insert("Appareils", "Radiateur", 3000, 0)],
};
const DOCUMENTS = [["1", "Plan RDC.dwg", "uploaded"], ["2", "Maquette.ifc", "uploaded"], ["3", "CCTP.pdf", "uploaded"], ["4", "Refusé.dxf", "rejected"]]
  .map(([documentId, fileName, uploadStatus]) => ({ documentId, fileName, uploadStatus }));
let choice: unknown;

beforeEach(() => {
  original.sources = [];
  choice = { revision: 0, selection: null };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json({ ok: true, data: url.endsWith("/ifc-selection") ? choice : { workspace: { documents: DOCUMENTS } } })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const ready = (drawn: Extract<CadOriginalState, { status: "ready" }>["original"]) => { original.state = { status: "ready", original: drawn } satisfies CadOriginalState; };
const drawing = (fixture = PLAN, maxEntities?: number) => ready({ kind: "drawing", drawing: readDxf(dxfBytes(fixture), maxEntities ? { limits: { maxEntities } } : undefined) });
async function open(label: string, unit: string | null, file = "Plan RDC.dwg") {
  const onImport = vi.fn();
  render(<><h2 id="title">Relevé</h2><BimSurveyImport projectId={PROJECT} posteLabel={label} expectedUnit={unit} titleId="title" surveyOnly={false}
    onBack={vi.fn()} onBusyChange={vi.fn()} onImport={onImport} /></>);
  const source = await screen.findByLabelText("Source");
  fireEvent.change(source, { target: { value: within(source).getByRole<HTMLOptionElement>("option", { name: file }).value } });
  return onImport;
}
const rows = () => screen.getAllByRole("row").slice(1).map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent).join(" · "));

describe("a plan or a model of the dossier", () => {
  it("offers those whose quantities are read, and joins the counts chosen to the poste", async () => {
    drawing();
    const onImport = await open("Fourniture de radiateurs", "u");
    expect(screen.getAllByRole("option").slice(0, 3).map((option) => option.textContent)).toEqual(["Fichier Excel ou CSV", "Plan RDC.dwg", "Maquette.ifc"]);
    expect(original.sources[0]).toMatchObject({ url: expect.stringContaining("/files/1/preview"), drawingUrl: expect.stringContaining("/files/1/drawing") });
    await screen.findByRole("table");
    expect(rows()).toEqual(["Radiateur · 1", "Lavabo · 2"]);
    expect(screen.getByText("Fichier exploitable")).toBeVisible();
    for (const field of ["Fichier Excel ou CSV", "Colonne de quantité", "Lien vers la vue Dalux (facultatif)", "Unité du dessin"]) expect(screen.queryByLabelText(field)).toBeNull();

    addFileToDossier.mockResolvedValueOnce({ ok: true, documentId: SURVEY, fileName: "Relevé BIM.csv" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Lavabo" }));
    fireEvent.click(screen.getByRole("button", { name: "Joindre le relevé et continuer" }));
    await waitFor(() => expect(onImport).toHaveBeenCalledWith({ quantity: 2, unit: "u", note: `Relevé BIM · ${SURVEY}` }));
    const joined = await (addFileToDossier.mock.calls[0][1] as File).text();
    expect(joined.split("\r\n")[1]).toMatch(/^Plan RDC\.dwg;.*;2;u;;Lavabo;/);
  });

  it("gives the metres of a poste by the metre, in the unit chosen for the plan", async () => {
    drawing();
    await open("Alimentation EF", "ml");
    await screen.findByRole("table");
    expect(rows()).toEqual(["Canalisation · EF Ø25 · Ø 25 mm · 6", "Canalisation · EC Ø25 · Ø 25 mm · 4"]);
    expect(screen.getByRole("columnheader", { name: "Quantité (ml)" })).toBeVisible();
    expect(screen.getByText(/^Sans raccords ni verticales/)).toBeVisible();
    // Two searches add up, and the whole row is the control.
    fireEvent.click(screen.getByText("EF Ø25"));
    fireEvent.change(screen.getByLabelText("Filtrer les lignes"), { target: { value: "EC" } });
    fireEvent.click(screen.getByRole("button", { name: "Sélectionner les lignes filtrées" }));
    expect(screen.getByText(/^Sélection · 2 lignes · 10/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Unité du dessin"), { target: { value: "0.01" } });
    await waitFor(() => expect(rows()[0]).toContain(" · 60"));
  });

  it("shows centimetres and joins the exact metres", async () => {
    drawing({ ...PLAN, entities: [line("Tuyau EF Ø25", 0, 0, 6004.4, 0), line("Tuyau EC Ø25", 0, 900, 4004.4, 900)] });
    const onImport = await open("Alimentation EF", "ml");
    await screen.findByRole("table");
    expect(rows().map((row) => row.split(" · ").at(-1))).toEqual(["6", "4"]);
    fireEvent.click(screen.getByRole("button", { name: "Sélectionner les lignes filtrées" }));
    expect(screen.getByText("Sélection · 2 lignes · 10,01 ml")).toBeVisible();
    addFileToDossier.mockResolvedValueOnce({ ok: true, documentId: SURVEY, fileName: "Relevé BIM.csv" });
    fireEvent.click(screen.getByRole("button", { name: "Joindre le relevé et continuer" }));
    await waitFor(() => expect(onImport).toHaveBeenCalledWith(expect.objectContaining({ quantity: 10.0088 })));
  });

  it("asks for the unit of a plan only where metres are wanted", async () => {
    const unknown = { ...PLAN, header: [[9, "$ACADVER"], [1, "AC1027"]] } satisfies DxfFixture;
    drawing(unknown);
    await open("Alimentation EF", "ml");
    expect(screen.getByText(/^Unité inconnue/)).toBeVisible();
    expect(screen.queryByText(/^Aucune quantité/)).toBeNull();
    cleanup();
    await open("Radiateurs", "u");
    expect(screen.getByText("Fichier exploitable")).toBeVisible();
    expect(screen.queryByText(/^Sans raccords/)).toBeNull();
    expect(await screen.findByRole("table")).toBeVisible();
  });

  it("gives no line of a file read in part, nor in a unit it does not measure", async () => {
    drawing(PLAN, 1);
    await open("Radiateurs", "u");
    expect(await screen.findByRole("alert")).toHaveTextContent("Ne reprenez pas ces quantités");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: "Joindre le relevé et continuer" })).toBeNull();
    cleanup();
    drawing();
    await open("Isolation", "m²");
    expect(await screen.findByText("Aucune quantité en m² dans ce fichier.")).toBeVisible();
  });

  it("keeps to the networks chosen in the dossier for a model", async () => {
    const model = await readIfc(networksIfc()), count = model.networks!.items.length;
    const identity = { sha256: "a".repeat(64), catalogue: "b".repeat(64) };
    ready({ kind: "ifc", model, identity });
    await open("Réseau", null, "Maquette.ifc");
    await screen.findByRole("table");
    const all = rows().length;
    cleanup();
    choice = { revision: 1, selection: { ...identity, mask: `1${"0".repeat(count - 1)}` } };
    await open("Réseau", null, "Maquette.ifc");
    await screen.findByRole("table");
    expect(rows().length).toBeLessThan(all);
    cleanup();
    choice = { revision: 1, selection: { ...identity, sha256: "c".repeat(64), mask: "1".repeat(count) } };
    await open("Réseau", null, "Maquette.ifc");
    expect(await screen.findByRole("alert")).toHaveTextContent("autre version");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("returns to a spreadsheet, and says why a file is not read", async () => {
    original.state = { status: "error", message: "Ce DXF n’est pas lisible." } satisfies CadOriginalState;
    await open("Radiateurs", "u");
    expect(screen.getByRole("alert")).toHaveTextContent("Ce DXF n’est pas lisible.");
    fireEvent.change(screen.getByLabelText("Source"), { target: { value: "" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Coller les cellules du tableur")).toBeVisible();
  });
});
