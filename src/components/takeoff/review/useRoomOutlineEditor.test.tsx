import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RoomOutlinePanel } from "@/components/takeoff/review/RoomOutlinePanel";
import {
  useRoomOutlineEditor,
  type RemovedRoomOutline,
  type SavedRoomOutline,
  type UpdatedRoomOutline,
} from "@/components/takeoff/review/useRoomOutlineEditor";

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
  onUpdated = () => {},
  onRemoved = () => {},
  onBatchSettled = () => {},
  reload = () => {},
}: {
  jobId?: string;
  pageId?: string | null;
  onSaved?: (saved: SavedRoomOutline, meta?: { batch?: boolean; interrupted?: boolean }) => void;
  onUpdated?: (updated: UpdatedRoomOutline) => void;
  onRemoved?: (removed: RemovedRoomOutline) => void;
  onBatchSettled?: (lastSavedItemId: string, savedCount: number) => void;
  reload?: () => void;
}) {
  const editor = useRoomOutlineEditor(jobId, pageId, onSaved, [], { onUpdated, onRemoved, onBatchSettled });
  useEffect(() => {
    editorRef.current = editor;
  });
  return <RoomOutlinePanel canEdit disabled={false} editor={editor} reload={reload} />;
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
    // onSaved runs before React commits the next draft to the harness.
    await waitFor(() => expect(editorRef.current!.draft?.mode).toBe("find"));
    expect(onSaved).toHaveBeenCalledTimes(1);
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
    await waitFor(() => expect(editorRef.current!.draft).toBeNull());
    expect(onSaved).toHaveBeenCalledTimes(2);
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

describe("useRoomOutlineEditor batch detection (propose_batch)", () => {
  it("detects candidates with designation/finish_tag, requires designation before saving, and validates selected drafts explicitly", async () => {
    const sentCommands: Array<Record<string, unknown>> = [];
    let saveCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sentCommands.push(body);
      if (body.action === "propose_batch") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              action: "propose_batch",
              candidates: [
                {
                  outline: [[0, 0], [4, 0], [4, 3], [0, 3]],
                  area_m2: 12,
                  designation: "Bureau 101",
                  finish_tag: "LVT-1",
                  overlaps: [],
                  overlap_m2: 0,
                },
                {
                  outline: [[5, 0], [9, 0], [9, 3], [5, 3]],
                  area_m2: 12,
                  designation: null,
                  finish_tag: "CAR-2",
                  overlaps: [],
                  overlap_m2: 0,
                },
                {
                  outline: [[0, 4], [4, 4], [4, 7], [0, 7]],
                  area_m2: 12,
                  designation: "Chevauchement",
                  finish_tag: null,
                  overlaps: [{ item_id: ITEM_1, designation: "Existant", overlap_m2: 4 }],
                  overlap_m2: 4,
                },
              ],
              total: 3,
              truncated: false,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      saveCount += 1;
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            action: "saved",
            item_id: saveCount === 1 ? ITEM_1 : ITEM_2,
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
              polygon_m: (body.outline as [number, number][]).flat(),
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

    fireEvent.click(screen.getByRole("button", { name: "Détecter les pièces de la feuille" }));
    await waitFor(() => expect(screen.getByText(/3 pièces détectées/)).toBeVisible());

    // Never auto-saves on detection
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Désignation pièce détectée 1")).toHaveValue("Bureau 101");
    expect(screen.getByLabelText("Repère pièce détectée 1")).toHaveValue("LVT-1");
    expect(screen.getByLabelText("Désignation pièce détectée 2")).toHaveValue("");
    expect(screen.getByLabelText("Repère pièce détectée 2")).toHaveValue("CAR-2");

    // Overlapping candidate 3 is unchecked by default -> 2 selected
    const validateBtn = screen.getByRole("button", { name: "Valider la sélection (2)" });
    fireEvent.click(validateBtn);
    expect(screen.getByText(/Renseignez la désignation de chaque pièce sélectionnée/)).toBeVisible();
    expect(screen.getByText("Désignation requise.")).toBeVisible();
    expect(sentCommands).toHaveLength(1); // Only propose_batch, zero saves

    // Name candidate 2 and adjust finish_tag of candidate 1
    fireEvent.change(screen.getByLabelText("Désignation pièce détectée 2"), { target: { value: "Sanitaire" } });
    fireEvent.change(screen.getByLabelText("Repère pièce détectée 1"), { target: { value: "LVT-2" } });

    fireEvent.click(screen.getByRole("button", { name: "Valider la sélection (2)" }));
    expect(await screen.findByText("2 pièces enregistrées.")).toBeVisible();
    expect(onSaved).toHaveBeenCalledTimes(2);

    const saveCalls = sentCommands.filter((cmd) => cmd.action === "save");
    expect(saveCalls).toHaveLength(2);
    expect(saveCalls[0]).toMatchObject({ designation: "Bureau 101", finish_tag: "LVT-2" });
    expect(saveCalls[1]).toMatchObject({ designation: "Sanitaire", finish_tag: "CAR-2" });

    // Remaining unchecked candidate stays available in batch list
    expect(screen.getByText(/1 pièce détectée/)).toBeVisible();
  });

  it("rotates the intent UUID when editing a failed batch candidate before retrying", async () => {
    const sentIntents: string[] = [];
    let saveAttempt = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (body.action === "propose_batch") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              action: "propose_batch",
              candidates: [
                {
                  outline: [[0, 0], [4, 0], [4, 3], [0, 3]],
                  area_m2: 12,
                  designation: "Bureau 101",
                  finish_tag: "LVT-1",
                  overlaps: [],
                  overlap_m2: 0,
                },
              ],
              total: 1,
              truncated: false,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      sentIntents.push(String(body.intent));
      saveAttempt += 1;
      if (saveAttempt === 1) {
        return new Response(JSON.stringify({ ok: false, error: { message: "Erreur temporaire" } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            action: "saved",
            item_id: ITEM_1,
            page_id: PAGE_1,
            designation: String(body.designation),
            finish_tag: (body.finish_tag as string | null) ?? null,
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

    const onSaved = vi.fn();
    render(<Harness onSaved={onSaved} />);
    fireEvent.click(screen.getByRole("button", { name: "Détecter les pièces de la feuille" }));
    await waitFor(() => expect(screen.getByText(/1 pièce détectée/)).toBeVisible());

    fireEvent.click(screen.getByRole("button", { name: "Valider la sélection (1)" }));
    await waitFor(() => expect(editorRef.current!.error).toBe("Erreur temporaire"));
    expect(sentIntents).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("Désignation pièce détectée 1"), { target: { value: "Bureau 101 bis" } });
    fireEvent.click(screen.getByRole("button", { name: "Valider la sélection (1)" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));

    expect(sentIntents).toHaveLength(2);
    expect(sentIntents[1]).not.toBe(sentIntents[0]);
  });

  it("detects overlaps between batch candidates and unchecks overlapping peers before validation", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            action: "propose_batch",
            candidates: [
              {
                outline: [[0, 0], [4, 0], [4, 3], [0, 3]],
                area_m2: 12,
                designation: "Zone A",
                finish_tag: "LVT-1",
                overlaps: [],
                overlap_m2: 0,
              },
              {
                outline: [[2, 0], [6, 0], [6, 3], [2, 3]],
                area_m2: 12,
                designation: "Zone B",
                finish_tag: "LVT-1",
                overlaps: [],
                overlap_m2: 0,
              },
            ],
            total: 2,
            truncated: false,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Détecter les pièces de la feuille" }));
    await waitFor(() => expect(screen.getByText(/2 pièces détectées/)).toBeVisible());

    expect(screen.getByRole("button", { name: "Valider la sélection (0)" })).toBeDisabled();
    expect(screen.getByText(/Chevauchement : 6\s*m² avec Zone B/)).toBeVisible();
    expect(screen.getByText(/Chevauchement : 6\s*m² avec Zone A/)).toBeVisible();
  });

  it("warns when moving a batch candidate vertex into a peer and refreshes remaining peers after individual save", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (body.action === "propose_batch") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              action: "propose_batch",
              candidates: [
                {
                  outline: [[0, 0], [4, 0], [4, 3], [0, 3]],
                  area_m2: 12,
                  designation: "Zone A",
                  finish_tag: "LVT-1",
                  overlaps: [],
                  overlap_m2: 0,
                },
                {
                  outline: [[5, 0], [9, 0], [9, 3], [5, 3]],
                  area_m2: 12,
                  designation: "Zone B",
                  finish_tag: "LVT-1",
                  overlaps: [],
                  overlap_m2: 0,
                },
              ],
              total: 2,
              truncated: false,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const outline = body.outline as Array<[number, number]>;
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            action: "saved",
            item_id: ITEM_1,
            page_id: PAGE_1,
            designation: String(body.designation),
            finish_tag: (body.finish_tag as string | null) ?? null,
            area_m2: 21,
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
              polygon_m: outline.flat(),
              length_m: null,
              area_m2: 21,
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
    fireEvent.click(screen.getByRole("button", { name: "Détecter les pièces de la feuille" }));
    await waitFor(() => expect(screen.getByText(/2 pièces détectées/)).toBeVisible());

    // Initially disjoint -> both selected
    expect(screen.getByRole("button", { name: "Valider la sélection (2)" })).toBeEnabled();

    // Open contour adjustment for Zone A and drag its right edge into Zone B ([5..9, 0..3])
    fireEvent.click(screen.getAllByRole("button", { name: "Ajuster le contour" })[0]!);
    act(() => {
      editorRef.current!.moveVertex(1, [7, 0]);
      editorRef.current!.moveVertex(2, [7, 3]);
    });
    expect(screen.getByText(/Chevauchement détecté : 6\s*m² avec Zone B/)).toBeVisible();

    // Save adjusted Zone A -> remaining Zone B must now show overlap with Zone A and be unchecked
    fireEvent.click(screen.getByRole("button", { name: "Valider la pièce" }));
    expect(await screen.findByText(/Chevauchement : 6\s*m² avec Zone A/)).toBeVisible();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Valider la sélection (0)" })).toBeDisabled();
  });

  it("reconciles an in-flight batch write and triggers onBatchSettled even if clear() interrupts the batch", async () => {
    let resolveFirstSave: ((value: Response) => void) | null = null;
    const sentSaveDesignations: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (body.action === "propose_batch") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              data: {
                action: "propose_batch",
                candidates: [
                  {
                    outline: [[0, 0], [4, 0], [4, 3], [0, 3]],
                    area_m2: 12,
                    designation: "Pièce A",
                    finish_tag: "LVT-1",
                    overlaps: [],
                    overlap_m2: 0,
                  },
                  {
                    outline: [[10, 0], [14, 0], [14, 3], [10, 3]],
                    area_m2: 12,
                    designation: "Pièce B",
                    finish_tag: "CAR-2",
                    overlaps: [],
                    overlap_m2: 0,
                  },
                ],
                total: 2,
                truncated: false,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      sentSaveDesignations.push(String(body.designation));
      return new Promise<Response>((resolve) => {
        resolveFirstSave = resolve;
      });
    });

    const onSaved = vi.fn();
    const onBatchSettled = vi.fn();
    render(<Harness onSaved={onSaved} onBatchSettled={onBatchSettled} />);

    fireEvent.click(screen.getByRole("button", { name: "Détecter les pièces de la feuille" }));
    await waitFor(() => expect(screen.getByText(/2 pièces détectées/)).toBeVisible());

    fireEvent.click(screen.getByRole("button", { name: "Valider la sélection (2)" }));
    await waitFor(() => expect(sentSaveDesignations).toEqual(["Pièce A"]));

    // User clears editor scope while Pièce A's HTTP save is already in flight
    act(() => {
      editorRef.current!.clear();
    });

    // Server commits Pièce A and returns 200
    await act(async () => {
      resolveFirstSave!(
        new Response(
          JSON.stringify({
            ok: true,
            data: {
              action: "saved",
              item_id: ITEM_1,
              page_id: PAGE_1,
              designation: "Pièce A",
              finish_tag: "LVT-1",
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
        ),
      );
    });

    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ itemId: ITEM_1 }), { batch: true, interrupted: true });
    expect(onBatchSettled).toHaveBeenCalledWith(ITEM_1, 1);
    // Pièce B must NOT be sent after scope interruption
    expect(sentSaveDesignations).toEqual(["Pièce A"]);
  });

  it("keeps drawing by hand available when the file does not hold the sheet whole", async () => {
    const message = "La page 1 ne peut pas être lue en entier : une partie du dessin est coupée ou abîmée dans le fichier.";
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_ERROR", message } }),
      { status: 422, headers: { "content-type": "application/json" } }));
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Proposer une pièce" }));
    await act(async () => { await editorRef.current!.place([2, 1.5]); });
    expect(screen.getByText(message)).toBeVisible();
    expect(screen.getByRole("button", { name: "Tracer le contour" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Recharger le plan" })).toBeNull();
  });

  it("shows a clear empty message when propose_batch finds no closed room", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          data: { action: "propose_batch", candidates: [], total: 0, truncated: false },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Détecter les pièces de la feuille" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Aucune nouvelle pièce fermée détectée sur cette feuille."),
    );
  });
});

describe("useRoomOutlineEditor update and remove with optimistic concurrency", () => {
  const UPDATED_AT = "2026-12-08T10:00:00.123456+00:00";
  const NEXT_UPDATED_AT = "2026-12-08T10:05:00.654321+00:00";

  it("sends minimal update diff with expected_updated_at, and handles 409 conflicts by showing Recharger le plan", async () => {
    const sentCommands: Array<Record<string, unknown>> = [];
    let attempt = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sentCommands.push(body);
      attempt += 1;
      if (attempt === 1) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              action: "updated",
              item_id: ITEM_1,
              page_id: PAGE_1,
              designation: "Bureau 101 rénové",
              finish_tag: "CAR-3",
              note: "Accès PMR",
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
              updated_at: NEXT_UPDATED_AT,
              replayed: false,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          ok: false,
          error: { message: "La pièce a changé depuis sa lecture. Rechargez le plan." },
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    });

    const onUpdated = vi.fn();
    const reload = vi.fn();
    render(<Harness onUpdated={onUpdated} reload={reload} />);

    act(() => {
      editorRef.current!.startEdit({
        itemId: ITEM_1,
        pageId: PAGE_1,
        designation: "Bureau 101",
        finishTag: "LVT-1",
        note: "Ancienne note",
        outline: [[0, 0], [4, 0], [4, 3], [0, 3]],
        areaM2: 12,
        updatedAt: UPDATED_AT,
      });
    });

    // Save button disabled until something actually changes
    expect(screen.getByRole("button", { name: "Enregistrer les modifications" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Désignation de la pièce"), { target: { value: "Bureau 101 rénové" } });
    fireEvent.change(screen.getByLabelText("Repère de finition (facultatif)"), { target: { value: "CAR-3" } });
    fireEvent.change(screen.getByLabelText("Remarque (facultatif)"), { target: { value: "Accès PMR" } });

    fireEvent.click(screen.getByRole("button", { name: "Enregistrer les modifications" }));
    // onUpdated runs before React commits the cleared draft. Wait for the
    // editor used by startEdit to reflect the completed update.
    await waitFor(() => expect(editorRef.current!.statusMessage).toBe("Pièce mise à jour."));
    expect(screen.getByText("Pièce mise à jour.")).toBeVisible();
    expect(onUpdated).toHaveBeenCalledTimes(1);

    expect(sentCommands[0]).toMatchObject({
      action: "update",
      page_id: PAGE_1,
      item_id: ITEM_1,
      expected_updated_at: UPDATED_AT,
      designation: "Bureau 101 rénové",
      finish_tag: "CAR-3",
      note: "Accès PMR",
    });
    expect(sentCommands[0]).not.toHaveProperty("outline");
    expect(onUpdated).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: ITEM_1,
        designation: "Bureau 101 rénové",
        finishTag: "CAR-3",
        note: "Accès PMR",
        updatedAt: NEXT_UPDATED_AT,
      }),
    );

    // Second edit triggers 409 conflict -> stale state + reload button
    act(() => {
      editorRef.current!.startEdit({
        itemId: ITEM_1,
        pageId: PAGE_1,
        designation: "Bureau 101 rénové",
        finishTag: "CAR-3",
        note: "Accès PMR",
        outline: [[0, 0], [4, 0], [4, 3], [0, 3]],
        areaM2: 12,
        updatedAt: UPDATED_AT,
      });
    });
    fireEvent.change(screen.getByLabelText("Désignation de la pièce"), { target: { value: "Autre nom" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer les modifications" }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("La pièce a changé depuis sa lecture. Rechargez le plan."),
    );
    expect(sentCommands).toHaveLength(2);
    expect(sentCommands[1]).toMatchObject({
      action: "update",
      item_id: ITEM_1,
      expected_updated_at: UPDATED_AT,
      designation: "Autre nom",
    });
    expect(onUpdated).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Recharger le plan" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("removes a saved room with explicit confirmation and optional motif", async () => {
    const sentCommands: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sentCommands.push(body);
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            action: "removed",
            item_id: ITEM_1,
            page_id: PAGE_1,
            updated_at: NEXT_UPDATED_AT,
            replayed: false,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const onRemoved = vi.fn();
    render(<Harness onRemoved={onRemoved} />);

    act(() => {
      editorRef.current!.startEdit({
        itemId: ITEM_1,
        pageId: PAGE_1,
        designation: "Bureau 101",
        finishTag: "LVT-1",
        note: null,
        outline: [[0, 0], [4, 0], [4, 3], [0, 3]],
        areaM2: 12,
        updatedAt: UPDATED_AT,
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Retirer la pièce" }));
    const motifInput = screen.getByLabelText("Motif du retrait (facultatif)");
    expect(motifInput.closest("form")).toBeNull();
    fireEvent.change(motifInput, { target: { value: "Doublon vérifié" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmer le retrait" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Pièce retirée du relevé."));
    expect(onRemoved).toHaveBeenCalledTimes(1);
    expect(sentCommands[0]).toMatchObject({
      action: "remove",
      page_id: PAGE_1,
      item_id: ITEM_1,
      expected_updated_at: UPDATED_AT,
      reason: "Doublon vérifié",
    });
  });

  it("mints a new intent UUID when clearing finish_tag (null) after an update where finish_tag was omitted (undefined)", async () => {
    const sentCommands: Array<Record<string, unknown>> = [];
    let attempt = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sentCommands.push(body);
      attempt += 1;
      if (attempt === 1) {
        return new Response(JSON.stringify({ ok: false, error: { message: "Erreur réseau" } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            action: "updated",
            item_id: ITEM_1,
            page_id: PAGE_1,
            designation: "Bureau 101 rénové",
            finish_tag: null,
            note: null,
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
            updated_at: NEXT_UPDATED_AT,
            replayed: false,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const onUpdated = vi.fn();
    render(<Harness onUpdated={onUpdated} />);
    act(() => {
      editorRef.current!.startEdit({
        itemId: ITEM_1,
        pageId: PAGE_1,
        designation: "Bureau 101",
        finishTag: "LVT-1",
        note: null,
        outline: [[0, 0], [4, 0], [4, 3], [0, 3]],
        areaM2: 12,
        updatedAt: UPDATED_AT,
      });
    });

    fireEvent.change(screen.getByLabelText("Désignation de la pièce"), { target: { value: "Bureau 101 rénové" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer les modifications" }));
    expect(await screen.findByText("Erreur réseau")).toBeVisible();
    expect(sentCommands).toHaveLength(1);
    expect(sentCommands[0]).not.toHaveProperty("finish_tag");

    fireEvent.change(screen.getByLabelText("Repère de finition (facultatif)"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer les modifications" }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalledTimes(1));

    expect(sentCommands).toHaveLength(2);
    expect(sentCommands[1]).toHaveProperty("finish_tag", null);
    expect(sentCommands[1].intent).not.toBe(sentCommands[0].intent);
  });
});
