import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AssistantDockContext, type RegisteredRoomOutlinePage } from "@/components/assistant/dock-context";
import { RoomOutlineDraftPath, RoomOutlineHandles } from "@/components/takeoff/review/RoomOutlineLayer";
import { RoomOutlinePanel } from "@/components/takeoff/review/RoomOutlinePanel";
import { useRoomOutlineEditor, type SavedRoomOutline } from "@/components/takeoff/review/useRoomOutlineEditor";
import { useRoomOutlineTools } from "@/components/takeoff/review/useRoomOutlineTools";
import { desktopProposalTools, desktopReadTools } from "@/lib/webmcp/desktop-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";

const JOB = "44444444-4444-4444-8444-444444444444";
const PAGE = "66666666-6666-4666-8666-666666666666";
const SAVED_ITEM = "99999999-9999-4999-8999-999999999999";
const EXISTING_ITEM = "88888888-8888-4888-8888-888888888888";

function Harness({ onSaved }: { onSaved: (saved: SavedRoomOutline) => void }) {
  const editor = useRoomOutlineEditor(JOB, PAGE, onSaved);
  useRoomOutlineTools({
    jobId: JOB,
    pageId: PAGE,
    sourcePage: 1,
    name: "A9.1-sols-fictif.pdf",
    revision: "B",
    widthM: 20,
    heightM: 15,
    scaleLabel: "1/100",
    surfaces: [{ id: EXISTING_ITEM, designation: "Bureau 101", surface_m2: 12, bounds_m: [0, 0, 4, 3] }],
    hasDraft: editor.draft !== null,
    propose: editor.proposeFromTool,
    applyAssistantProposal: editor.applyAssistantProposal,
  });
  return (
    <div>
      <RoomOutlinePanel canEdit disabled={false} editor={editor} reload={() => {}} />
      <svg>
        <RoomOutlineDraftPath editor={editor} toScreen={(value) => value * 10} />
      </svg>
      <RoomOutlineHandles
        editor={editor}
        toScreen={(value) => value * 10}
        pointAt={() => null}
        clampToPage={(point) => point}
      />
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (document as Document & { modelContext?: unknown }).modelContext;
});

describe("useRoomOutlineTools + RoomOutlinePanel (WebMCP, Desktop MCP, Assistant)", () => {
  it("exposes lire_feuille_pieces and proposer_contour_piece to WebMCP and Desktop MCP, opens an editable draft, and only saves on explicit validation", async () => {
    const registeredWebMcp = new Map<string, WebMcpTool>();
    (document as Document & { modelContext?: unknown }).modelContext = {
      registerTool: vi.fn(async (tool: WebMcpTool) => {
        registeredWebMcp.set(tool.name, tool);
      }),
    };

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.action === "propose") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              action: "propose",
              outline: [[3, 0], [7, 0], [7, 3], [3, 3]],
              area_m2: 12,
              overlaps: [{ item_id: EXISTING_ITEM, designation: "Bureau 101", overlap_m2: 3 }],
              overlap_m2: 3,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            action: "saved",
            item_id: SAVED_ITEM,
            page_id: PAGE,
            designation: body.designation,
            finish_tag: body.finish_tag ?? null,
            area_m2: 12,
            geometry: {
              schema_version: 1,
              kind: "surface",
              network: null,
              material: null,
              dn: null,
              zone: null,
              level: null,
              groups: ["proposal:piece"],
              segments_m: [],
              polygon_m: [3, 0, 7, 0, 7, 3, 3, 3],
              length_m: null,
              area_m2: 12,
              transform: null,
            },
            overlaps: [],
            overlap_m2: 0,
            replayed: false,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const onSaved = vi.fn();
    render(<Harness onSaved={onSaved} />);

    // Both tools are registered in WebMCP and Desktop MCP bridge.
    await waitFor(() => expect(registeredWebMcp.has("proposer_contour_piece")).toBe(true));
    expect(desktopReadTools().map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["lire_feuille_pieces", "proposer_contour_piece"]),
    );
    expect(desktopProposalTools().map((tool) => tool.name)).toContain("proposer_contour_piece");

    // 1. Read sheet via tool.
    const sheet = await registeredWebMcp.get("lire_feuille_pieces")!.execute({}, { signal: new AbortController().signal });
    expect(sheet).toMatchObject({ feuille: PAGE, echelle: "1/100", brouillon_en_cours: false });

    // 2. Propose room outline via tool -> opens draft on screen, never saves.
    let result: object | undefined;
    await act(async () => {
      result = await registeredWebMcp.get("proposer_contour_piece")!.execute(
        { feuille: PAGE, designation: "Bureau 102", finition: "LVT-1", point_m: [5, 1.5] },
        { signal: new AbortController().signal },
      );
    });
    expect(result).toMatchObject({
      feuille: PAGE,
      designation: "Bureau 102",
      finition: "LVT-1",
      surface_proposee_m2: 12,
      chevauchement_m2: 3,
      etat: "brouillon_a_valider",
    });
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByTestId("room-outline-draft")).toBeInTheDocument();
    expect(screen.getByText(/Chevauchement détecté/i)).toBeVisible();
    expect(screen.getByLabelText("Désignation de la pièce")).toHaveValue("Bureau 102");
    expect(screen.getByLabelText("Repère de finition (facultatif)")).toHaveValue("LVT-1");

    // 3. Explicit human validation persists the room contour.
    fireEvent.click(screen.getByRole("button", { name: "Valider la pièce" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ itemId: SAVED_ITEM, designation: "Bureau 102", areaM2: 12 }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toMatchObject({
      action: "save",
      page_id: PAGE,
      designation: "Bureau 102",
      finish_tag: "LVT-1",
    });
  });

  it("opens an editable draft when the integrated assistant dispatches room_outline_proposal", async () => {
    const registerRoomOutlinePage = vi.fn((value: RegisteredRoomOutlinePage) => {
      void value;
      return () => undefined;
    });
    const onSaved = vi.fn();
    render(
      <AssistantDockContext.Provider value={{ registerRoomOutlinePage } as never}>
        <Harness onSaved={onSaved} />
      </AssistantDockContext.Provider>,
    );

    await waitFor(() => expect(registerRoomOutlinePage).toHaveBeenCalled());
    const registered = registerRoomOutlinePage.mock.calls.at(-1)![0];
    expect(registered.sheet()).toEqual({ jobId: JOB, pageId: PAGE });

    let accepted = false;
    act(() => {
      accepted = registered.run({
        kind: "room_outline_proposal",
        jobId: JOB,
        pageId: PAGE,
        designation: "Salle de réunion",
        finishTag: "MOQ-2",
        note: "Vérifier seuil",
        outline: [[4, 0], [9, 0], [9, 4], [4, 4]],
        areaM2: 20,
        overlaps: [],
        overlapM2: 0,
      });
    });

    expect(accepted).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByTestId("room-outline-draft")).toBeInTheDocument();
    expect(screen.getByLabelText("Désignation de la pièce")).toHaveValue("Salle de réunion");
    expect(screen.getByLabelText("Repère de finition (facultatif)")).toHaveValue("MOQ-2");
    expect(screen.getByLabelText("Remarque (facultatif)")).toHaveValue("Vérifier seuil");
  });
});
