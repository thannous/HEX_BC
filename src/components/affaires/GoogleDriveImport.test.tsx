import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { GoogleDriveImport, openGoogleDriveImport } from "./GoogleDriveImport";
import { rememberDriveSelection, takeDriveSelection } from "./drive-selection";
import { openGooglePicker } from "./google-picker";

vi.mock("./google-picker", () => ({ openGooglePicker: vi.fn() }));
import type {
  DriveFile,
  DriveListing,
  DriveLocation,
  DriveState,
} from "@/lib/affaires/google-drive/contracts";

const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const folder: DriveFile = {
  id: "folder_demo",
  name: "Dossier fictif",
  mimeType: "application/vnd.google-apps.folder",
  parents: ["root_demo"],
};
const plan: DriveFile = {
  id: "plan_demo",
  name: "plan.pdf",
  mimeType: "application/pdf",
  size: "5",
  version: "1",
  parents: [folder.id],
};
const native: DriveFile = {
  id: "native_demo",
  name: "Plan natif",
  mimeType: "application/vnd.google-apps.document",
  version: "1",
  parents: [folder.id],
};
const cctp: DriveFile = {
  id: "cctp_demo",
  name: "cctp.pdf",
  mimeType: "application/pdf",
  size: "6",
  version: "1",
  parents: [folder.id],
};
const shared: DriveFile = {
  id: "maxime_demo",
  name: "Drive de Maxime",
  mimeType: "application/vnd.google-apps.folder",
};
const connection = (id = ACCOUNT, email = "poc@example.invalid") => ({
  id,
  email,
  displayName: "Compte fictif",
  status: "active" as const,
  writeEnabled: false,
  grantVersion: "44444444-4444-4444-8444-444444444444",
  connectedAt: "2026-10-29T10:00:00Z",
});
const affaireFolder = {
  folderId: folder.id,
  folderName: folder.name,
  sharedDriveId: null,
  connectionId: ACCOUNT,
  linkedAt: "2026-10-28T10:00:00.000Z",
  url: "https://drive.google.com/drive/folders/folder_demo",
};

type Request = {
  action: string;
  connectionId?: string;
  location?: DriveLocation;
  files?: Array<{ id: string; folderId?: string }>;
  folderId?: string;
};
function response(data: unknown) {
  return new Response(JSON.stringify({ ok: true, data }));
}
const posted = (action: string) =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([, options]) => options?.body)
    .map(([, options]) => JSON.parse(String(options!.body)) as Request)
    .filter((request) => request.action === action);

// A fake of the affaire's Drive route: accounts and links live on the "server", never a Google token.
let state: DriveState;
let folders: Record<string, DriveFile[]>;
let answer: (request: Request) => Promise<Response> | Response | undefined;
function listingFor(location: DriveLocation): DriveListing {
  if (location.kind === "shared_with_me") return { location, files: [shared] };
  if (location.kind === "shared_drives") return { location, files: [] };
  if (location.folderId === "root")
    return {
      location,
      folder: { id: "root_demo", name: "Mon Drive", mimeType: folder.mimeType },
      files: [folder],
    };
  const current = [folder, shared, ...Object.values(folders).flat()].find(
    (item) => item.id === location.folderId,
  );
  return { location, folder: current, files: folders[location.folderId] ?? [] };
}
async function serve(request: Request) {
  const custom = await answer(request);
  if (custom) return custom;
  if (request.action === "list")
    return response({ listing: listingFor(request.location!) });
  const files = request.files!;
  state = {
    ...state,
    links: [
      ...state.links,
      ...files.map((file) => ({
        documentId: `document_${file.id}`,
        uploadId: "upload_demo",
        source: {
          provider: "google_drive" as const,
          fileId: file.id,
          sourceName: `${file.id}.pdf`,
          sourceUrl: `https://drive.google.com/file/d/${file.id}/view`,
          folderId: file.folderId ?? null,
          folderName: null,
          revision: "1",
          linkedAt: "2026-10-28T10:00:00.000Z",
          connectionAvailable: true,
        },
      })),
    ],
  };
  return response({
    results: files.map((file) => ({
      fileId: file.id,
      name: file.id === cctp.id ? cctp.name : plan.name,
      status: "linked",
      message: "Lien enregistré. Analyse en cours.",
    })),
    uploads: ["upload_demo"],
  });
}
async function openPanel() {
  await userEvent.click(
    screen.getByRole("button", { name: "Ajouter depuis Google Drive" }),
  );
}
async function openOnAffaireFolder() {
  await openPanel();
  return screen.findByRole("heading", {
    name: "Dossier ouvert : Dossier fictif",
  });
}

describe("GoogleDriveImport (route and Google simulated)", () => {
  const onUploadComplete = vi.fn();
  beforeEach(() => {
    state = {
      enabled: true,
      projectName: "Affaire fictive",
      connections: [connection()],
      folder: affaireFolder,
      links: [],
    };
    folders = { [folder.id]: [plan, native] };
    answer = () => undefined;
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/dashboard/affaires/project_demo");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, options?: RequestInit) =>
        options?.body
          ? serve(JSON.parse(String(options.body)))
          : response(state),
      ),
    );
    onUploadComplete.mockClear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("retains a cumulative selection across cancel and duplicate picks, and explains skipped Google Sheets", async () => {
    state = { ...state, pickerRead: true, folder: null };
    answer = request => request.action === "picker_read" ? response({}) : undefined;
    vi.mocked(openGooglePicker).mockResolvedValueOnce([plan]).mockResolvedValueOnce([])
      .mockResolvedValueOnce([plan, cctp, { ...native, mimeType: "application/vnd.google-apps.spreadsheet" }]);
    render(<GoogleDriveImport projectId="project_demo" onUploadComplete={onUploadComplete} />);
    await openPanel();
    const picker = await screen.findByRole("button", { name: "Choisir les fichiers dans Google Drive" });
    await userEvent.click(picker);
    await userEvent.click(picker);
    expect(screen.getByText("1 fichier sélectionné")).toBeVisible();
    await userEvent.click(picker);
    expect(screen.getByText("2 fichiers sélectionnés")).toBeVisible();
    expect(screen.getByText(/Pour lier cette feuille Google Sheets/)).toHaveTextContent(".xlsx");
    await userEvent.click(screen.getByRole("button", { name: "Lier à l’affaire" }));
    expect(posted("link_files")[0].files).toEqual([{ id: plan.id }, { id: cctp.id }]);
  });

  it("offers reconnection immediately on an expired picker and reopens after consent without posting the draft", async () => {
    state = { ...state, pickerRead: true, folder: null };
    answer = () => {
      state = { ...state, connections: [{ ...connection(), status: "reconnect_required" }] };
      return new Response(JSON.stringify({ error: { message: "Accès expiré" } }), { status: 401 });
    };
    const first = render(<GoogleDriveImport projectId="project_demo" onUploadComplete={onUploadComplete} />);
    await openPanel();
    await userEvent.click(await screen.findByRole("button", { name: "Choisir les fichiers dans Google Drive" }));
    expect(await screen.findByRole("link", { name: "Reconnecter ce compte" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retirer ce compte" })).toBeNull();
    first.unmount();
    rememberDriveSelection("project_demo", ACCOUNT, true, [{ file: plan }]);
    state = { ...state, connections: [connection()] };
    window.history.replaceState(null, "", `/dashboard/affaires/project_demo?view=dossier&drive=connected&driveConnection=${ACCOUNT}`);
    render(<GoogleDriveImport projectId="project_demo" onUploadComplete={onUploadComplete} />);
    expect(await screen.findByText(/Sélection retrouvée/)).toBeVisible();
    expect(screen.getByText(plan.name)).toBeVisible();
    expect(window.location.search).toBe("?view=dossier");
    expect(takeDriveSelection("project_demo", state, ACCOUNT)).toEqual([]);
    expect(posted("link_files")).toEqual([]);
  });

  it("discards drafts for another affaire, another account, a changed mode, expired storage or a refused return", () => {
    const save = () => rememberDriveSelection("project_demo", ACCOUNT, false, [{ file: plan, folder }]);
    save();
    expect(takeDriveSelection("other", state, ACCOUNT)).toEqual([]);
    save();
    expect(takeDriveSelection("project_demo", state, null)).toEqual([]);
    save();
    expect(takeDriveSelection("project_demo", { ...state, pickerRead: true }, ACCOUNT)).toEqual([]);
    save();
    expect(takeDriveSelection("project_demo", { ...state, connections: [connection("other")] }, "other")).toEqual([]);
    save();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 601000);
    try { expect(takeDriveSelection("project_demo", state, ACCOUNT)).toEqual([]); }
    finally { clock.mockRestore(); }
    save();
    expect(takeDriveSelection("project_demo", state, ACCOUNT)).toEqual([{
      file: { id: plan.id, name: plan.name }, folder: { id: folder.id, name: folder.name },
    }]);
  });

  it.each([true, false])("refreshes the account after a preview 401 before recommending reconnection (%s)", async expired => {
    render(<GoogleDriveImport projectId="project_demo" onUploadComplete={onUploadComplete} />);
    await openOnAffaireFolder();
    if (expired) state = { ...state, connections: [{ ...connection(), status: "reconnect_required" }] };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: { message: "Accès expiré" } }, { status: 401 }));
    await userEvent.click(screen.getByRole("button", { name: "Lire plan.pdf" }));
    if (expired) expect(await screen.findByRole("link", { name: "Reconnecter ce compte" })).toBeVisible();
    else expect(await screen.findByText(/Rouvrez le fichier/)).toBeVisible();
  });

  it("only sends visible, eligible files when a filter is active", async () => {
    folders[folder.id] = [plan, cctp, native];
    render(<GoogleDriveImport projectId="project_demo" onUploadComplete={onUploadComplete} />);
    await openOnAffaireFolder();
    await userEvent.type(screen.getByRole("textbox", { name: "Rechercher dans le dossier Drive" }), "PLAN");
    expect(screen.queryByRole("button", { name: "Sélectionner tout ce dossier" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Sélectionner les fichiers affichés (1)" }));
    await userEvent.click(screen.getByRole("button", { name: "Lier à l’affaire" }));
    expect(posted("link_files")[0].files).toEqual([{ id: plan.id, folderId: folder.id }]);
  });

  it("shows failed names and only retries temporary errors, retaining the original receipt", async () => {
    folders[folder.id] = [plan, cctp];
    answer = request => request.action === "link_files" && request.files?.length === 2 ? response({
      uploads: [], results: request.files.map(({ id }) => ({
        fileId: id, name: id, status: "failed", message: id === plan.id ? "Quota" : "Introuvable", retryable: id === plan.id,
      })),
    }) : undefined;
    render(<GoogleDriveImport projectId="project_demo" onUploadComplete={onUploadComplete} />);
    await openOnAffaireFolder();
    await userEvent.click(screen.getByRole("button", { name: "Sélectionner tout ce dossier" }));
    await userEvent.click(screen.getByRole("button", { name: "Lier à l’affaire" }));
    expect(await screen.findByText("Aucune pièce liée")).toBeVisible();
    expect(screen.getByText(cctp.name, { selector: "strong" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Reprendre les fichiers en échec" }));
    expect(posted("link_files")[1].files).toEqual([{ id: plan.id, folderId: folder.id }]);
    expect(await screen.findByText(/1 lien enregistré · 0 déjà en place · 1 en échec/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reprendre les fichiers en échec" })).toBeNull();
  });

  it("checks active links before offering to retry a lost server response", async () => {
    const refresh = vi.fn();
    answer = request => {
      if (request.action !== "link_files") return;
      answer = () => undefined;
      return serve(request).then(() => { throw new TypeError("Connection lost"); });
    };
    render(<GoogleDriveImport projectId="project_demo" onUploadComplete={onUploadComplete} onRefresh={refresh} />);
    await openOnAffaireFolder();
    await userEvent.click(screen.getByRole("checkbox", { name: "Sélectionner plan.pdf" }));
    await userEvent.click(screen.getByRole("button", { name: "Lier à l’affaire" }));
    expect(await screen.findByText(/Lien vérifié dans le dossier/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reprendre les fichiers en échec" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Voir les documents de l’affaire" }));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("lets a member review and remove files explicitly chosen in the read-only Picker", async () => {
    state = { ...state, pickerRead: true, folder: null };
    answer = (request) => request.action === "picker_read"
      ? response({ accessToken: "fixture-picker-token", apiKey: "fixture-picker-key", projectNumber: "123456" })
      : undefined;
    vi.mocked(openGooglePicker).mockResolvedValue([{ id: plan.id, name: plan.name }, { id: cctp.id, name: cctp.name }]);
    render(<GoogleDriveImport projectId="project_demo" onUploadComplete={onUploadComplete} />);
    await openPanel();
    const choose = await screen.findByRole("button", { name: "Choisir les fichiers dans Google Drive" });
    await userEvent.click(choose);
    await userEvent.click(await screen.findByRole("button", { name: "Retirer cctp.pdf" }));
    expect(posted("link_files")).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Lier à l’affaire" }));
    await screen.findByText("Vos fichiers sont liés à l’affaire");
    expect(posted("list")).toEqual([]);
    expect(posted("picker_read")).toEqual([{ action: "picker_read", connectionId: ACCOUNT }]);
    expect(posted("link_files")).toEqual([{ action: "link_files", connectionId: ACCOUNT, files: [{ id: plan.id }] }]);
  });

  it("steps out of sight while Google's selector is open, and comes back with the files chosen", async () => {
    state = { ...state, pickerRead: true, folder: null };
    answer = (request) => request.action === "picker_read"
      ? response({ accessToken: "fixture-picker-token", apiKey: "fixture-picker-key", projectNumber: "123456" })
      : undefined;
    let pick: (files: { id: string; name: string }[]) => void = () => undefined;
    vi.mocked(openGooglePicker).mockReturnValue(new Promise((resolve) => { pick = resolve; }));
    render(<GoogleDriveImport projectId="project_demo" onUploadComplete={onUploadComplete} />);
    await openPanel();
    const dialog = screen.getByRole("dialog", { name: "Ajouter depuis Google Drive" });
    expect(dialog).toBeVisible();
    await userEvent.click(await screen.findByRole("button", { name: "Choisir les fichiers dans Google Drive" }));
    // Google's selector lives in the page, under the top layer: a dialog left in sight would cover it.
    await waitFor(() => expect(dialog).not.toBeVisible());
    expect(document.querySelector("[data-slot='dialog-backdrop']")).not.toBeVisible();
    pick([{ id: plan.id, name: plan.name }]);
    await waitFor(() => expect(dialog).toBeVisible());
    expect(document.querySelector("[data-slot='dialog-backdrop']")).toBeVisible();
  });

  it("opens one dialog for a request when the affaire mounts two: the one named, else the first", async () => {
    render(<>
      <GoogleDriveImport projectId="project_demo" onUploadComplete={onUploadComplete} showTrigger={false} />
      <GoogleDriveImport projectId="project_demo" host="documents" onUploadComplete={onUploadComplete} showTrigger={false} fallbackFocus={{ current: document.body }} />
    </>);

    act(() => openGoogleDriveImport("project_demo", "documents"));
    const named = await screen.findAllByRole("dialog", { name: "Ajouter depuis Google Drive" });
    expect(named).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    act(() => openGoogleDriveImport("project_demo"));
    expect(await screen.findAllByRole("dialog", { name: "Ajouter depuis Google Drive" })).toHaveLength(1);
  });

  it("announces folder loading, keeps the selection and returns to the parent folder", async () => {
    const archives: DriveFile = {
      id: "child_demo",
      name: "Archives",
      mimeType: folder.mimeType,
      parents: [folder.id],
    };
    folders[folder.id] = [plan, native, archives];
    folders[archives.id] = [cctp];
    let finishNavigation: (result: Response) => void = () => {
      throw new Error("Navigation not started");
    };
    answer = (request) =>
      request.location?.kind === "folder" &&
      request.location.folderId === archives.id
        ? new Promise<Response>((resolve) => {
            finishNavigation = resolve;
          })
        : undefined;
    render(
      <GoogleDriveImport
        projectId="project_demo"
        onUploadComplete={onUploadComplete}
      />,
    );
    await openOnAffaireFolder();
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Sélectionner plan.pdf" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Ouvrir le dossier Archives" }),
    );
    expect(screen.getAllByRole("status")[0]).toHaveTextContent(
      "Chargement du dossier…",
    );
    await act(async () => {
      finishNavigation(
        response({
          listing: listingFor({ kind: "folder", folderId: archives.id }),
        }),
      );
    });
    expect(
      await screen.findByRole("heading", { name: "Dossier ouvert : Archives" }),
    ).toHaveFocus();
    expect(screen.getAllByRole("status")[0]).toHaveTextContent(
      "Contenu affiché : 0 dossiers · 1 fichier.",
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Sélectionner cctp.pdf" }),
    );
    expect(screen.getByText("2 fichiers sélectionnés")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Retour au dossier parent" }),
    );
    expect(
      await screen.findByRole("heading", {
        name: "Dossier ouvert : Dossier fictif",
      }),
    ).toHaveFocus();
    expect(
      screen.getByRole("checkbox", { name: "Sélectionner plan.pdf" }),
    ).toBeChecked();
    await userEvent.click(
      screen.getByRole("button", { name: "Lier à l’affaire" }),
    );
    expect((await screen.findByText(cctp.name, { selector: "strong" })).parentElement).toHaveTextContent("Lien enregistré. Analyse en cours.");
    // One lot, each file with the folder it was chosen in.
    expect(posted("link_files")[0].files).toEqual([
      { id: plan.id, folderId: folder.id },
      { id: cctp.id, folderId: archives.id },
    ]);
  });
  it("shows the single connected account and directs management to the profile", async () => {
    render(
      <GoogleDriveImport
        projectId="project_demo"
        onUploadComplete={onUploadComplete}
      />,
    );
    await openOnAffaireFolder();
    expect(
      screen.queryByRole("combobox", { name: "Compte Google" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Gérer mon compte Google" }),
    ).toHaveAttribute("href", "/dashboard/profile");
    expect(
      screen.queryByRole("link", { name: "Ajouter un compte" }),
    ).not.toBeInTheDocument();
  });
  it("opens without its own trigger only when another surface asks for this affaire", async () => {
    render(
      <GoogleDriveImport
        projectId="project_demo"
        onUploadComplete={onUploadComplete}
        showTrigger={false}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Ajouter depuis Google Drive" }),
    ).toBeNull();
    act(() => openGoogleDriveImport("other_project"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    act(() => openGoogleDriveImport("project_demo"));
    expect(
      await screen.findByRole("dialog", {
        name: "Ajouter depuis Google Drive",
      }),
    ).toBeVisible();
    expect(
      await screen.findByText("Destination :", { exact: false }),
    ).toHaveTextContent("Affaire fictive");
  });
});
