import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/dashboard/affaires/_actions/revision-scale", () => ({
  inspectRevisionScale: vi.fn(),
}));
vi.mock("./useAffaireDossier", () => ({
  readAffaireDossier: vi.fn(),
}));
vi.mock("@/lib/affaires/intake-upload-client", () => ({
  addFileToDossier: vi.fn(),
}));
vi.mock("@/lib/takeoff/plan-traces/revision-transfer-client", () => ({
  createPlanTracesRevisionTransferClient: vi.fn(),
}));

import { inspectRevisionScale } from "@/app/dashboard/affaires/_actions/revision-scale";
import { readAffaireDossier } from "./useAffaireDossier";
import { RevisionMeasureTransfer, type TransferContext } from "./RevisionMeasureTransfer";
import { IDENTITY } from "@/lib/cad/geometry";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { createPlanTracesRevisionTransferClient } from "@/lib/takeoff/plan-traces/revision-transfer-client";
import type { PlanTraceRevisionTransferPreview } from "@/lib/takeoff/plan-traces/revision-transfer-contracts";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const DOC_OLD = "a0000000-0000-4000-8000-000000000001";
const DOC_NEW = "a0000000-0000-4000-8000-000000000002";
const FILE_OLD = "b0000000-0000-4000-8000-000000000001";
const FILE_NEW = "b0000000-0000-4000-8000-000000000002";
const ITEM_INTACT = "d0000000-0000-4000-8000-000000000001";
const ITEM_CHANGED = "d0000000-0000-4000-8000-000000000002";
const TRACE_INTACT = "e0000000-0000-4000-8000-000000000001";
const TRACE_CHANGED = "e0000000-0000-4000-8000-000000000002";
const OLD_HASH = "a".repeat(64);
const NEW_HASH = "b".repeat(64);

const CANVAS = { width: 1000, height: 800 };

function makeRaster(changedPixels: Array<[number, number]> = []) {
  const changes = new Uint8Array(CANVAS.width * CANVAS.height);
  for (const [x, y] of changedPixels) changes[y * CANVAS.width + x] = 1;
  return { width: CANVAS.width, height: CANVAS.height, changes, older: IDENTITY };
}

function makePreview(overrides: Partial<PlanTraceRevisionTransferPreview> = {}): PlanTraceRevisionTransferPreview {
  return {
    sourceSha256: OLD_HASH,
    sourcePage: 1,
    targetSha256: NEW_HASH,
    targetPage: 1,
    sourceTraces: [
      {
        id: TRACE_INTACT,
        itemId: ITEM_INTACT,
        itemLabel: "Réseau EF cuivre DN22",
        expectedUnit: "ml",
        kind: "length",
        origin: "hand",
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.3, y: 0.2 },
        ],
        value: {
          measure: "length",
          metres: 12.5,
          scale: { usable: true, denominator: 50, provenance: { kind: "page", status: "verified" } },
        },
        sourcePageSize: { width: 1000, height: 800 },
        sourcePlanLogicalId: DOC_OLD,
        sourcePlanFileId: FILE_OLD,
      },
      {
        id: TRACE_CHANGED,
        itemId: ITEM_CHANGED,
        itemLabel: "Chape local technique",
        expectedUnit: "m²",
        kind: "surface",
        origin: "drawing",
        points: [
          { x: 0.5, y: 0.5 },
          { x: 0.8, y: 0.5 },
          { x: 0.8, y: 0.8 },
          { x: 0.5, y: 0.8 },
        ],
        value: {
          measure: "surface",
          squareMetres: 20,
          scale: { usable: true, denominator: 50, provenance: { kind: "page", status: "verified" } },
        },
        sourcePageSize: { width: 1000, height: 800 },
        sourcePlanLogicalId: DOC_OLD,
        sourcePlanFileId: FILE_OLD,
      },
    ],
    target: {
      planLogicalId: DOC_NEW,
      planFileId: FILE_NEW,
      planGeneration: "B",
      planContentSha256: NEW_HASH,
      page: 1,
      seenRevision: 0,
      registeredGeometry: null,
      scale: {
        status: "verified",
        reason: null,
        denominator: 50,
        cartouche: { denominator: 50, text: "1/50", labelled: true },
        format: { cartouche: "A1", page_mm: [841, 594], matches: true },
        cotes: [],
        calibration: null,
      },
      handScale: null,
      existingTraces: [],
      sentItemIds: [],
      edit: { allowed: true, reason: null },
    },
    ...overrides,
  };
}

function makeContext(overrides: Partial<TransferContext> = {}): TransferContext {
  return {
    canManage: true,
    projectId: PROJECT,
    previousId: DOC_OLD,
    currentId: DOC_NEW,
    currentUrl: "/api/fake-new.pdf",
    name: "Plan-RDC.pdf",
    previousPage: 1,
    currentPage: 1,
    oldHash: async () => OLD_HASH,
    newHash: async () => NEW_HASH,
    targetGeometry: { viewBox: [0, 0, 1000, 800], rotation: 0, userUnit: 1 },
    impacts: [],
    ...overrides,
  };
}

const previewMock = vi.fn();
const applyMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createPlanTracesRevisionTransferClient).mockReturnValue({
    preview: previewMock,
    apply: applyMock,
  });
  vi.mocked(readAffaireDossier).mockResolvedValue({
    workspace: { documents: [{ documentId: DOC_NEW, planRevisionImpacts: [] }] },
  } as never);
  vi.mocked(inspectRevisionScale).mockResolvedValue({
    ok: true,
    data: { width: 1000, height: 800, denominator: 50, scaleStatus: "verified" },
  } as never);
});

describe("RevisionMeasureTransfer — manual hand traces", () => {
  it("opens a vector contribution on the source job, even when the item and plan also have a later reading", async () => {
    const sourceJob = "a0000000-0000-4000-8000-000000000022";
    const sourceAnswer = "a0000000-0000-4000-8000-000000000023";
    const impact = { itemId: ITEM_INTACT, label: "Eau froide", page: 1, revision: "A", documentId: DOC_OLD,
      jobId: sourceJob, answerId: sourceAnswer, contributions: [] };
    vi.mocked(readAffaireDossier).mockResolvedValue({ workspace: { documents: [{ documentId: DOC_NEW, planRevisionImpacts: [impact] }] } } as never);
    previewMock.mockResolvedValueOnce(makePreview({ sourceTraces: [] }));
    render(<RevisionMeasureTransfer context={makeContext({ impacts: [impact] })} raster={makeRaster([])} registration={IDENTITY} source={CANVAS} target={CANVAS} />);
    fireEvent.click(await screen.findByRole("button", { name: "Confirmer le calage et préparer le report du métré" }));
    const link = await screen.findByRole("link", { name: /Eau froide/ });
    const url = new URL(link.getAttribute("href")!, "http://localhost");
    expect([...url.searchParams.values()]).toEqual(expect.arrayContaining([ITEM_INTACT, DOC_OLD, sourceJob, sourceAnswer]));
    expect(url.hash).toBe("#poste-detail-preuve");
  });

  it("shows hand traces on a page without vector impacts, lets the user apply intact traces explicitly, and updates after apply", async () => {
    const initialPreview = makePreview();
    const afterApplyPreview = makePreview({
      target: {
        ...initialPreview.target!,
        seenRevision: 1,
        existingTraces: [
          {
            id: "f0000000-0000-4000-8000-000000000001",
            itemId: ITEM_INTACT,
            kind: "length",
            origin: "hand",
            points: [
              { x: 0.1, y: 0.2 },
              { x: 0.3, y: 0.2 },
            ],
            createdBy: "22222222-2222-4222-8222-222222222222",
            createdAt: "2026-12-08T10:00:00Z",
            value: initialPreview.sourceTraces[0].value,
          },
        ],
      },
    });
    previewMock
      .mockResolvedValueOnce(initialPreview) // mount probe
      .mockResolvedValueOnce(initialPreview) // prepare()
      .mockResolvedValueOnce(afterApplyPreview); // post-apply refresh
    applyMock.mockResolvedValueOnce({ outcome: "applied", revision: 1, appliedCount: 1 });

    // Pixel inside the changed room surface (x=650, y=520)
    render(
      <RevisionMeasureTransfer
        context={makeContext()}
        raster={makeRaster([[650, 520]])}
        registration={IDENTITY}
        source={CANVAS}
        target={CANVAS}
      />,
    );

    const prepareButton = await screen.findByRole("button", {
      name: "Confirmer le calage et préparer le report du métré",
    });
    fireEvent.click(prepareButton);

    await screen.findByText("Tracés à la main");
    expect(screen.getByText(/1 tracé\(s\) intact\(s\) reportable\(s\) · 1 à re-mesurer/)).toBeTruthy();
    expect(screen.getByText(/Réseau EF cuivre DN22 · Longueur · 12,50 m · Intact — reportable/)).toBeTruthy();
    expect(
      screen.getByText(/Chape local technique · Surface · 20,00 m² · Modification sur le tracé ou dans la zone\./),
    ).toBeTruthy();

    // Never auto-applied before user clicks
    expect(applyMock).not.toHaveBeenCalled();

    const applyButton = screen.getByRole("button", {
      name: "Reporter le tracé intact sur le nouvel indice",
    });
    fireEvent.click(applyButton);

    await waitFor(() => expect(applyMock).toHaveBeenCalledTimes(1));
    expect(applyMock.mock.calls[0][0]).toMatchObject({
      seenRevision: 0,
      traces: [
        expect.objectContaining({
          itemId: ITEM_INTACT,
          kind: "length",
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.3, y: 0.2 },
          ],
        }),
      ],
    });

    await screen.findByText("1 tracé reporté sur le nouvel indice.");
    expect(screen.getByText(/Déjà présent sur le nouvel indice/)).toBeTruthy();
  });

  it("reuses the exact same intentKey and trace IDs on retry after a network error, and reloads on stale", async () => {
    const initialPreview = makePreview();
    previewMock
      .mockResolvedValueOnce(initialPreview) // mount probe
      .mockResolvedValueOnce(initialPreview) // prepare
      .mockResolvedValueOnce({
        ...initialPreview,
        target: { ...initialPreview.target!, seenRevision: 3 },
      });

    applyMock
      .mockRejectedValueOnce(new Error("Connexion interrompue."))
      .mockResolvedValueOnce({ outcome: "stale", revision: 3, appliedCount: 0 });

    render(
      <RevisionMeasureTransfer
        context={makeContext()}
        raster={makeRaster([[650, 520]])}
        registration={IDENTITY}
        source={CANVAS}
        target={CANVAS}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Confirmer le calage et préparer le report du métré" }),
    );
    const applyButton = await screen.findByRole("button", {
      name: "Reporter le tracé intact sur le nouvel indice",
    });

    // First click fails with network error
    fireEvent.click(applyButton);
    await screen.findByText("Connexion interrompue.");

    // Retry reuses the same intentKey and trace ID
    fireEvent.click(applyButton);
    await screen.findByText(
      "Les tracés du nouvel indice ont changé : la liste a été actualisée, vérifiez avant de reporter.",
    );

    expect(applyMock).toHaveBeenCalledTimes(2);
    expect(applyMock.mock.calls[0][0].intentKey).toBe(applyMock.mock.calls[1][0].intentKey);
    expect(applyMock.mock.calls[0][0].traces[0].id).toBe(applyMock.mock.calls[1][0].traces[0].id);
  });

  it("refreshes the preview on a deterministic 409 refusal (e.g. newly sent item)", async () => {
    const initialPreview = makePreview();
    previewMock
      .mockResolvedValueOnce(initialPreview)
      .mockResolvedValueOnce(initialPreview)
      .mockResolvedValueOnce({
        ...initialPreview,
        target: { ...initialPreview.target!, sentItemIds: [ITEM_INTACT] },
      });

    applyMock.mockRejectedValueOnce(
      new TakeoffApiError("Ce plan a déjà été envoyé au devis.", 409, undefined, "TAKEOFF_TRACES_PLAN_SENT"),
    );

    render(
      <RevisionMeasureTransfer
        context={makeContext()}
        raster={makeRaster([[650, 520]])}
        registration={IDENTITY}
        source={CANVAS}
        target={CANVAS}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Confirmer le calage et préparer le report du métré" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Reporter le tracé intact sur le nouvel indice" }),
    );

    await screen.findByText("Ce plan a déjà été envoyé au devis.");
    expect(screen.getByText(/Poste déjà envoyé au devis/)).toBeTruthy();
  });

  it("informs the user when Indice B is not yet sealed while still showing projected traces", async () => {
    const unsealedPreview = makePreview({ target: null });
    previewMock.mockResolvedValue(unsealedPreview);

    render(
      <RevisionMeasureTransfer
        context={makeContext()}
        raster={makeRaster([[650, 520]])}
        registration={IDENTITY}
        source={CANVAS}
        target={CANVAS}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Confirmer le calage et préparer le report du métré" }),
    );
    await screen.findByText(/Le nouvel indice n’a pas encore été lu dans le métré/);
    expect(screen.queryByRole("button", { name: /Reporter .* sur le nouvel indice/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Télécharger le plan avec les métrés" })).toBeTruthy();
  });

  it("preserves existing vector impact summary text and surfaces an alert if hand traces fail to load", async () => {
    previewMock.mockRejectedValueOnce(new Error("Service tracés indisponible."));
    const impact = {
      documentId: DOC_OLD,
      page: 1,
      itemId: ITEM_INTACT,
      answerId: "ans-1",
      jobId: "job-1",
      planFileId: FILE_OLD,
      label: "Vannes d’isolement",
      contributions: [],
    };
    vi.mocked(readAffaireDossier).mockResolvedValue({
      workspace: { documents: [{ documentId: DOC_NEW, planRevisionImpacts: [impact] }] },
    } as never);

    render(
      <RevisionMeasureTransfer
        context={makeContext({ impacts: [impact as never] })}
        raster={makeRaster()}
        registration={IDENTITY}
        source={CANVAS}
        target={CANVAS}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Confirmer le calage et préparer le report du métré" }),
    );

    await screen.findByText("0 contribution(s) reportée(s) · 1 à revoir à la résolution comparée.");
    expect(screen.getByRole("alert").textContent).toContain("Service tracés indisponible.");
    expect(screen.queryByText("Tracés à la main")).toBeNull();
  });

  it("refuses lengths on a format-only target scale so unmeasurable traces cannot be applied directly", async () => {
    const formatOnlyPreview = makePreview({
      target: {
        ...makePreview().target!,
        scale: {
          status: "format",
          reason: null,
          denominator: 50,
          cartouche: { denominator: 50, text: "1/50", labelled: true },
          format: { cartouche: "A1", page_mm: [841, 594], matches: true },
          cotes: [],
          calibration: null,
        },
      },
    });
    previewMock.mockResolvedValue(formatOnlyPreview);
    vi.mocked(inspectRevisionScale).mockResolvedValue({
      ok: true,
      data: { width: 1000, height: 800, denominator: 50, scaleStatus: "format" },
    } as never);

    render(
      <RevisionMeasureTransfer
        context={makeContext()}
        raster={makeRaster([[650, 520]])}
        registration={IDENTITY}
        source={CANVAS}
        target={CANVAS}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Confirmer le calage et préparer le report du métré" }),
    );
    await screen.findByText(/L’échelle du cartouche n’est contrôlée par aucune cote/);
    expect(screen.queryByRole("button", { name: /Reporter .* sur le nouvel indice/ })).toBeNull();
  });
});
