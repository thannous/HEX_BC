import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RoomOutlinePanel } from "@/components/takeoff/review/RoomOutlinePanel";
import { useRoomOutlineEditor, type SavedRoomOutline } from "@/components/takeoff/review/useRoomOutlineEditor";

const JOB_A = "44444444-4444-4444-8444-444444444444";
const JOB_B = "55555555-5555-4555-8555-555555555555";
const PAGE_1 = "66666666-6666-4666-8666-666666666666";
const ITEM_1 = "99999999-9999-4999-8999-999999999991";
const ITEM_2 = "99999999-9999-4999-8999-999999999992";

const editorRef: { current: ReturnType<typeof useRoomOutlineEditor> | null } = { current: null };

function Harness({
  jobId = JOB_A,
  pageId = PAGE_1,
  onSaved = () => {},
}: {
  jobId?: string;
  pageId?: string | null;
  onSaved?: (saved: SavedRoomOutline) => void;
}) {
  const editor = useRoomOutlineEditor(jobId, pageId, onSaved);
  useEffect(() => {
    editorRef.current = editor;
  });
  return <RoomOutlinePanel canEdit disabled={false} editor={editor} reload={() => {}} />;
}

function mockProposeAndSave(options?: { failSave?: boolean; savedItemId?: string }) {
  let saveCalls = 0;
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.action === "propose") {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            action: "propose",
            outline: [[0, 0], [4, 0], [4, 3], [0, 3]],
            area_m2: 12,
            overlaps: [],
            overlap_m2: 0,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (options?.failSave) {
      return new Response(
        JSON.stringify({ ok: false, error: { message: "Erreur serveur fictive" } }),
        { status: 500, headers: { "content-type": "application/json" } },
      );
    }
    saveCalls += 1;
    return new Response(
      JSON.stringify({
        ok: true,
        data: {
          action: "saved",
          item_id: options?.savedItemId ?? (saveCalls === 1 ? ITEM_1 : ITEM_2),
          page_id: body.page_id,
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
            polygon_m: [0, 0, 4, 0, 4, 3, 0, 3],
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
}

afterEach(() => {
  cleanup();
  editorRef.current = null;
  vi.restoreAllMocks();
});

describe("useRoomOutlineEditor sticky finish_tag and chained room capture", () => {
  it("chains straight back into find mode with sticky finishTag on Valider et pièce suivante, and preserves idle on Valider la pièce", async () => {
    mockProposeAndSave();
    const onSaved = vi.fn();
    render(<Harness onSaved={onSaved} />);

    // Start first room manually
    fireEvent.click(screen.getByRole("button", { name: "Proposer une pièce" }));
    await act(async () => {
      await editorRef.current!.place([2, 1.5]);
    });

    fireEvent.change(screen.getByLabelText("Désignation de la pièce"), { target: { value: "Bureau 101" } });
    fireEvent.change(screen.getByLabelText("Repère de finition (facultatif)"), { target: { value: "LVT-1" } });
    fireEvent.change(screen.getByLabelText("Remarque (facultatif)"), { target: { value: "Seuil alu" } });

    // Chain to next room
    fireEvent.click(screen.getByRole("button", { name: "Valider et pièce suivante" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));

    // Immediately back in find mode with LVT-1 prefilled and blank designation/note
    expect(editorRef.current!.draft?.mode).toBe("find");
    expect(editorRef.current!.draft?.finishTag).toBe("LVT-1");
    expect(editorRef.current!.draft?.designation).toBe("");
    expect(editorRef.current!.draft?.note).toBe("");
    expect(screen.getByText(/Cliquez à l’intérieur de la pièce/i)).toBeVisible();
    expect(screen.getByText(/Repère de finition prérempli/i)).toHaveTextContent("LVT-1");

    // Click inside second room -> edit mode preserves sticky LVT-1
    await act(async () => {
      await editorRef.current!.place([2, 1.5]);
    });
    expect(screen.getByLabelText("Désignation de la pièce")).toHaveValue("");
    expect(screen.getByLabelText("Repère de finition (facultatif)")).toHaveValue("LVT-1");
    expect(screen.getByLabelText("Remarque (facultatif)")).toHaveValue("");

    // Normal save returns to idle while remembering LVT-1
    fireEvent.change(screen.getByLabelText("Désignation de la pièce"), { target: { value: "Bureau 102" } });
    fireEvent.click(screen.getByRole("button", { name: "Valider la pièce" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect(editorRef.current!.draft).toBeNull();
    expect(editorRef.current!.lastFinishTag).toBe("LVT-1");

    // Starting manually again still prefills LVT-1
    fireEvent.click(screen.getByRole("button", { name: "Proposer une pièce" }));
    expect(editorRef.current!.draft?.finishTag).toBe("LVT-1");
  });

  it("does not advance to next room or overwrite sticky finishTag when save fails", async () => {
    mockProposeAndSave({ failSave: true });
    const onSaved = vi.fn();
    render(<Harness onSaved={onSaved} />);

    fireEvent.click(screen.getByRole("button", { name: "Proposer une pièce" }));
    await act(async () => {
      await editorRef.current!.place([2, 1.5]);
    });
    fireEvent.change(screen.getByLabelText("Désignation de la pièce"), { target: { value: "Bureau 103" } });
    fireEvent.change(screen.getByLabelText("Repère de finition (facultatif)"), { target: { value: "CAR-2" } });

    fireEvent.click(screen.getByRole("button", { name: "Valider et pièce suivante" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Erreur serveur fictive"));

    expect(onSaved).not.toHaveBeenCalled();
    expect(editorRef.current!.draft?.mode).toBe("edit");
    expect(editorRef.current!.draft?.designation).toBe("Bureau 103");
    expect(editorRef.current!.lastFinishTag).toBe("");
  });

  it("never pollutes tool or assistant proposals with sticky lastFinishTag, and resets sticky tag on job change", async () => {
    mockProposeAndSave();
    const { rerender } = render(<Harness jobId={JOB_A} />);

    // Save one room with LVT-1 so lastFinishTag becomes LVT-1
    fireEvent.click(screen.getByRole("button", { name: "Proposer une pièce" }));
    await act(async () => {
      await editorRef.current!.place([2, 1.5]);
    });
    fireEvent.change(screen.getByLabelText("Désignation de la pièce"), { target: { value: "Bureau 101" } });
    fireEvent.change(screen.getByLabelText("Repère de finition (facultatif)"), { target: { value: "LVT-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Valider la pièce" }));
    await waitFor(() => expect(editorRef.current!.lastFinishTag).toBe("LVT-1"));

    // WebMCP proposeFromTool without finishTag must remain empty ""
    await act(async () => {
      await editorRef.current!.proposeFromTool(
        { designation: "Couloir", point: [2, 1.5] },
        new AbortController().signal,
      );
    });
    expect(editorRef.current!.draft?.finishTag).toBe("");

    act(() => editorRef.current!.clear());

    // Assistant workflow without finishTag must also remain empty ""
    act(() => {
      editorRef.current!.applyAssistantProposal({
        kind: "room_outline_proposal",
        jobId: JOB_A,
        pageId: PAGE_1,
        designation: "Hall",
        finishTag: null,
        note: null,
        outline: [[0, 0], [4, 0], [4, 3], [0, 3]],
        areaM2: 12,
        overlaps: [],
        overlapM2: 0,
      });
    });
    expect(editorRef.current!.draft?.finishTag).toBe("");

    // Switching jobId resets sticky finishTag
    rerender(<Harness jobId={JOB_B} />);
    expect(editorRef.current!.lastFinishTag).toBe("");
  });
});
