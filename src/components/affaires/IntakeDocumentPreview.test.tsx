import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { createEmptyAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { IntakeDocumentPreview } from "./IntakeDocumentPreview";

type CadProps = { url: string; drawingUrl?: string; fileName: string; canManage: boolean; expanded: boolean; onEnlargeableChange?(enlargeable: boolean): void };

const cad = vi.hoisted(() => ({ props: null as CadProps | null }));

vi.mock("./IntakeCadPreview", () => ({
  IntakeCadPreview: (props: CadProps) => {
    cad.props = props;
    return <div data-testid="cad-preview" data-expanded={props.expanded} />;
  },
}));
vi.mock("./IntakePdfPreview", () => ({
  IntakePdfPreview: ({ name }: { name: string }) => <div data-testid="pdf-preview">{name}</div>,
}));

const PROJECT = "11111111-1111-4111-8111-111111111111", DOCUMENT = "22222222-2222-4222-8222-222222222222";
const ENDPOINT = `/api/affaires/${PROJECT}/intake/files/${DOCUMENT}/preview`;

/** What the preview reads of a document of the dossier. */
function dossierDocument(fileName: string, mimeType: string, rest: Partial<DossierDocument> = {}): DossierDocument {
  return { documentId: DOCUMENT, fileName, mimeType, uploadStatus: "uploaded", isBeingDeleted: false, sizeBytes: 2_097_152, driveSource: null, ...rest } as DossierDocument;
}

function installFetch() {
  const fetchMock = vi.fn(async () => new Response(new Blob(["%PDF"], { type: "application/pdf" })));
  vi.stubGlobal("fetch", fetchMock);
  // jsdom makes no address for a blob: the test lends it the two functions, and takes them back.
  const before = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:piece"), revokeObjectURL: vi.fn() });
  onTestFinished(() => void Object.assign(URL, before));
  return fetchMock;
}

afterEach(() => {
  cad.props = null;
  vi.unstubAllGlobals();
});

describe("IntakeDocumentPreview", () => {
  it("shows saved slide evidence, the legacy conversion hint and the original without starting any read", async () => {
    const fetch = installFetch();
    const document = dossierDocument("Phasage.pptx", "application/octet-stream", {
      issues: [], extractedMetadata: createEmptyAffaireIntakeExtractedMetadata(),
    });
    const view = (piece: DossierDocument) => <IntakeDocumentPreview projectId={PROJECT} document={piece} />;
    const { rerender } = render(view(document));
    expect(screen.getByText(/après l'analyse/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Télécharger" })).toHaveAttribute("href", ENDPOINT + "?download=1");
    rerender(view({ ...document, extractedMetadata: { ...document.extractedMetadata, presentation: {
      count: 4, slides: [{ number: 3, text: "Pose | Zone Est | 12 juin", observations: ["Accès par la cour"] }],
    } } }));
    expect(screen.getByRole("heading", { name: "Diapositive 3 sur 4" })).toBeVisible();
    expect(screen.getByText("Pose | Zone Est | 12 juin")).toBeVisible();
    expect(screen.getByText("Accès par la cour")).toBeVisible();
    rerender(view({ ...document, fileName: "Ancien.ppt" }));
    expect(screen.getByText(/enregistrez-le en PPTX/)).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows a read-only workbook beside its import action without sending the original to the browser", async () => {
    const open = vi.fn();
    const fetch = vi.fn(async () => Response.json({ ok: true, data: {
      kind: "excel", sheets: ["DPGF Lot 08"], columns: ["A", "B"], truncated: false,
      rows: [{ number: 1, cells: { A: "Désignation", B: "Quantité" } }, { number: 2, cells: { A: "Lavabo", B: "3" } }],
    } }));
    vi.stubGlobal("fetch", fetch);
    render(<IntakeDocumentPreview projectId={PROJECT} document={dossierDocument("04-DPGF.xlsx", "application/octet-stream")}
      importDpgf={{ busy: false, open }} />);
    expect(await screen.findByRole("table", { name: "DPGF Lot 08" })).toHaveTextContent("Lavabo");
    expect(fetch).toHaveBeenCalledExactlyOnceWith(ENDPOINT + "?preview=office&sheet=0", expect.objectContaining({
      cache: "no-store", headers: { "X-MergeOne-DCE": "1" },
    }));
    expect(open).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Importer cette DPGF" }));
    expect(open).toHaveBeenCalledOnce();
  });
  it("reads a CAD original in the browser, from its download", async () => {
    const fetchMock = installFetch();
    render(<IntakeDocumentPreview projectId={PROJECT} document={dossierDocument("Réseaux.dxf", "image/vnd.dxf")} canManage />);
    // The reader is fetched when a drawing is opened: the pages that show none do not carry it.
    expect(screen.getByRole("status")).toHaveTextContent("Lecture du plan…");
    expect(await screen.findByTestId("cad-preview")).toBeInTheDocument();
    expect(cad.props).toMatchObject({ url: `${ENDPOINT}?download=1`, fileName: "Réseaux.dxf", canManage: true, expanded: false });
    // The preview route is not asked for a picture of it.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Télécharger" })).toHaveAttribute("href", `${ENDPOINT}?download=1`);
    // A DXF is the drawing itself: nothing is asked of the converter.
    expect(cad.props?.drawingUrl).toBeUndefined();
  });

  it("gives a DWG the address where the server converts it, and no other original", async () => {
    installFetch();
    const { rerender } = render(<IntakeDocumentPreview projectId={PROJECT} document={dossierDocument("Plan RDC.DWG", "image/vnd.dwg")} />);
    await screen.findByTestId("cad-preview");
    expect(cad.props).toMatchObject({ url: `${ENDPOINT}?download=1`, drawingUrl: `/api/affaires/${PROJECT}/intake/files/${DOCUMENT}/drawing` });
    rerender(<IntakeDocumentPreview projectId={PROJECT} document={dossierDocument("Maquette.rvt", "application/octet-stream")} />);
    await screen.findByTestId("cad-preview");
    expect(cad.props?.drawingUrl).toBeUndefined();
  });

  it("opens the large view of a drawing once it is drawn, and only its own", async () => {
    installFetch();
    render(<IntakeDocumentPreview projectId={PROJECT} document={dossierDocument("Réseaux.dxf", "image/vnd.dxf")} />);
    await screen.findByTestId("cad-preview");
    expect(cad.props?.canManage).toBe(false);
    expect(screen.queryByRole("button", { name: "Agrandir le document" })).toBeNull();

    act(() => cad.props?.onEnlargeableChange?.(true));
    await userEvent.click(screen.getByRole("button", { name: "Agrandir le document" }));
    expect(screen.getByTestId("cad-preview")).toHaveAttribute("data-expanded", "true");
    // The large view is the drawing's: the dialog of the other formats stays closed.
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not read a CAD original that is not in the dossier", () => {
    installFetch();
    render(<IntakeDocumentPreview projectId={PROJECT} document={dossierDocument("Plan.dwg", "image/vnd.dwg", { uploadStatus: "rejected" })} />);
    expect(screen.queryByTestId("cad-preview")).toBeNull();
    expect(screen.getByText("Ce fichier n'est pas disponible.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Télécharger" })).toBeNull();
  });

  it("shows the other formats as before, in their own dialog", async () => {
    const fetchMock = installFetch();
    render(<IntakeDocumentPreview projectId={PROJECT} document={dossierDocument("CCTP.pdf", "application/pdf")} />);
    expect(await screen.findByTestId("pdf-preview")).toHaveTextContent("CCTP.pdf");
    expect(fetchMock).toHaveBeenCalledWith(ENDPOINT, expect.objectContaining({ cache: "no-store" }));
    expect(screen.queryByTestId("cad-preview")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Agrandir le document" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Aperçu de la pièce du dossier.");
  });
});

describe("Drive version and connection", () => {
  const driveSource = { provider: "google_drive", sourceName: "plan.xlsx", revision: "1", sourceUrl: "https://example.invalid",
    connectionAvailable: true, fileId: "plan", linkedAt: "2026-02-01", folderId: null, folderName: null } as const;
  it("names the recorded version and does not launch a new analysis without a click", async () => {
    const review = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: { versionStatus: "newer" } })));
    render(<IntakeDocumentPreview projectId={PROJECT} canManage onReviewDriveVersion={review}
      document={dossierDocument("plan.xlsx", "application/octet-stream", { driveSource })} />);
    expect(await screen.findByText(/Révision 1 enregistrée/)).toBeVisible();
    expect(review).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Relire la version Drive" }));
    expect(review).toHaveBeenCalledOnce();
  });
  it("replaces broken actions with a reattachment path for a detached file", async () => {
    const relink = vi.fn();
    const fetch = installFetch();
    render(<IntakeDocumentPreview projectId={PROJECT} canManage onRelinkDrive={relink}
      document={dossierDocument("cctp.txt", "text/plain", { driveSource: { ...driveSource, connectionAvailable: false } })} />);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "Télécharger" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Rattacher dans Drive" }));
    expect(relink).toHaveBeenCalledOnce();
  });
});
