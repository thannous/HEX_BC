import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { GoogleDriveImport, openGoogleDriveImport } from "./GoogleDriveImport";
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
    expect(screen.getByText("2 fichier(s) sélectionné(s)")).toBeVisible();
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
    await screen.findByText("cctp.pdf : Lien enregistré. Analyse en cours.");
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
