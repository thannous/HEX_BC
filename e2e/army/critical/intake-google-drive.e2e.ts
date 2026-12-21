import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { createClient } from "@supabase/supabase-js";
import { expect } from "e2e";
import { localClient } from "../takeoff/native-ui";
import { localDriveStore } from "./google-drive-local-store";
import { localDriveIntakeWorker } from "./google-drive-local-analysis";
import type { DriveFile } from "@/lib/affaires/google-drive/contracts";
import { relativeOutputPath } from "../local/sdk-results";
import { armyTest, createEstimateViaWizard, readEstimate, recordEvidence, resolveDownload } from "./fixtures";
import { waitForHydration } from "./hydration-support";

const driveTest = armyTest.extend<{ ownDriveConnection: (id: string) => void }>({
  ownDriveConnection: async ({}, provideFixture) => {
    let connectionId: string | undefined;
    try {
      await provideFixture(id => { connectionId = id; });
    } finally {
      if (connectionId) {
        const { client } = await localClient();
        const { error } = await client.from("google_drive_connections").delete().eq("id", connectionId);
        expect(error).toBeNull();
      }
    }
  },
});

// A folder selection includes descendants and later pages. The receipt and the
// database must agree on which links failed and which ones remain to retry.
driveTest("DRV03 links 45 Drive files, retries three failures and refreshes the same brief", {
  session: "army", trace: "off", tags: ["critical", "google-drive", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army, ownDriveConnection }) => {
  const ui = { app, screen, browser, army };
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-DRV03`, title: "Dossier complet" }, army);
  const source = await PDFDocument.create();
  source.addPage().drawText("PLAN FICTIF RESEAU RDC - Google Drive");
  const exportedPdf = await source.save();
  const openedFiles: Array<string | null> = [];
  const folder = (id: string, name: string) => ({ id, name, mimeType: "application/vnd.google-apps.folder" });
  const spreadsheet = new Uint8Array(await readFile("public/exemple-dpgf.xlsx"));
  const cctp = new TextEncoder().encode("CCTP - Cahier des clauses techniques particulières, plomberie. Article 4.2 Tuyauterie cuivre.");
  const bytesForFile = ({ mimeType }: DriveFile) => mimeType === "application/pdf" ? exportedPdf
    : mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ? spreadsheet : cctp;
  const file = (index: number, parent: string): DriveFile => {
    const id = `file_${index}`;
    const content = index === 44 ? { name: "plan-reseau-rdc.pdf", mimeType: "application/pdf", size: String(exportedPdf.byteLength) }
      : index === 22 ? { name: "DPGF-reseau.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: String(spreadsheet.byteLength) }
      : { name: `CCTP-${index}.txt`, mimeType: "text/plain", size: String(cctp.byteLength) };
    return { id, ...content, version: "1", parents: [parent] };
  };
  const mainFolder = folder("parent", "Projet");
  const childFolder = folder("child", "Plans");
  const otherFolder = folder("other", "Autre");
  const root = folder("root", "Mon Drive");
  const parentFirst = Array.from({ length: 20 }, (_, i) => file(i, mainFolder.id));
  const parentSecond = Array.from({ length: 24 }, (_, i) => file(i + 20, mainFolder.id));
  const childFile = file(44, childFolder.id);
  const otherFiles = Array.from({ length: 20 }, (_, i) => file(i + 45, otherFolder.id));
  const selectedFiles = [...parentFirst, ...parentSecond, childFile];
  const filesById = new Map([...selectedFiles, ...otherFiles].map((item) => [item.id, item]));
  const foldersById = new Map([mainFolder, childFolder, otherFolder, root].map((item) => [item.id, item]));
  const retryIds = ["file_7", "file_22", "file_44"];
  const batches: Array<Array<{ id: string; folderId: string }>> = [];
  const { client, userId } = await localClient();
  const store = await localDriveStore(army.runPrefix);
  const project = await client.from("estimate_projects").select("id,tenant_id,name,user_id,is_archived")
    .eq("id", ids.projectId).single();
  expect(project.error).toBeNull();
  const access = { context: { supabase: client, tenantId: project.data!.tenant_id, userId }, project: project.data! } as Parameters<typeof store.linkDriveFiles>[0];
  const server = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const fixture = await localDriveIntakeWorker(army.runPrefix);
  const scope = { projectId: ids.projectId, tenantId: access.context.tenantId, payerId: userId };
  const profile = { permissionId: `fixture_${army.runPrefix}`, emailAddress: "drive-fixture@example.invalid", displayName: "Compte Drive fictif" };
  const connectionId = await fixture.simulateGoogle(filesById, bytesForFile, async (worker, refreshToken) => {
    const configuration = worker.driveConfiguration();
    if (!configuration.enabled) throw new Error("Owned Drive configuration unavailable.");
    return worker.saveDriveConnection(
      access.context, configuration, profile, { refreshToken, accessToken: "expired", expiresAt: 0 },
      { purpose: "read", generation: await worker.readDriveAuthorizationGeneration(access.context) },
    );
  });
  ownDriveConnection(connectionId);
  const account = { id: connectionId, email: profile.emailAddress, displayName: profile.displayName, status: "active", writeEnabled: false, grantVersion: "33333333-3333-4333-8333-333333333333", connectedAt: "2026-10-29T12:00:00Z" };
  async function analyze(pieceCount: number, dossierSize: number) {
    const readBriefs = () => client.from("affaire_briefs").select("id,received_pieces")
      .eq("project_id", ids.projectId);
    async function run(phase: "classify" | "brief", outcome: "launched" | "brief_only", count: number) {
      const launch = await server.rpc("start_affaire_intake_ai_batch", {
        p_project_id: ids.projectId, p_tenant_id: scope.tenantId, p_payer_id: userId,
        p_selection: { source: "rules_only", phase }, p_retry: false,
      });
      expect(launch.error).toBeNull();
      expect(launch.data).toEqual([expect.objectContaining({ outcome, piece_count: count })]);
      const launchId = launch.data![0].batch_id as string;
      await fixture.simulateGoogle(filesById, bytesForFile, (worker) =>
        worker.processAffaireIntakeAnalysisLaunch(launchId, null, scope));
      expect((await client.from("affaire_intake_uploads").select("status,completed_at")
        .eq("id", launchId).single()).data).toEqual({ status: "ready", completed_at: expect.any(String) });
      return launchId;
    }
    const before = await readBriefs();
    expect(before.error).toBeNull();
    const classification = await run("classify", "launched", pieceCount);
    expect((await readBriefs()).data).toEqual(before.data);
    const validated = await client.from("affaire_intake_documents")
      .update({ classification_source: "manual", manually_overridden_at: new Date().toISOString() })
      .eq("project_id", ids.projectId).eq("analysis_launch_id", classification)
      .eq("classification_status", "classified").neq("document_kind", "a_classer").select("id");
    expect(validated.error).toBeNull();
    expect(validated.data).toHaveLength(pieceCount);
    await run("brief", "brief_only", 0);
    const briefs = await readBriefs();
    expect(briefs.error).toBeNull();
    expect(briefs.data).toHaveLength(1);
    expect(briefs.data![0].received_pieces).toHaveLength(dossierSize);
    return briefs.data![0].id;
  }
  const state = { enabled: true, projectName: "Dossier complet", connections: [account], folder: null };
  function recordSelection(selections: Array<{ id: string; folderId: string }>) {
    return store.linkDriveFiles(access, { connectionId: account.id, files: selections.map(({ id, folderId }) => ({
      file: filesById.get(id)!, folder: foldersById.get(folderId)!,
    })) });
  }
  await browser.route(`**/api/affaires/${ids.projectId}/intake/google-drive/files/native?*`, async (route) => {
    openedFiles.push(new URL(route.request.url).searchParams.get("connectionId"));
    await route.fulfill({
      body: exportedPdf,
      contentType: "application/pdf",
      headers: { "Content-Disposition": "attachment; filename*=UTF-8''Document%20Google.pdf" },
    });
  });
  await browser.route(`**/api/affaires/${ids.projectId}/intake/google-drive`, async (route) => {
    if (route.request.method === "GET") {
      const links = await store.readDriveLinks(access);
      await route.fulfill({ json: { ok: true, data: { ...state, links } } });
      return;
    }
    const request = JSON.parse(route.request.postData ?? "{}");
    if (request.action === "check_version") {
      // The integrated preview verifies the selected linked document immediately.
      const linked = await store.readDriveLinks(access);
      expect(linked.some(entry => entry.documentId === request.documentId)).toBe(true);
      await route.fulfill({ json: { ok: true, data: { versionStatus: "unchanged" } } });
      return;
    }
    if (request.action === "list") {
      const id = request.location.folderId as string;
      const locationFolder = foldersById.get(id);
      if (!locationFolder) throw new Error("Unknown fictional Drive folder.");
      const files = id === root.id ? [mainFolder, otherFolder]
        : id === mainFolder.id && !request.pageToken ? [childFolder, ...parentFirst]
        : id === mainFolder.id ? parentSecond
        : id === otherFolder.id ? otherFiles
        : [childFile, { id: "native", name: "Document Google", mimeType: "application/vnd.google-apps.document", version: "1" }];
      await route.fulfill({ json: { ok: true, data: { listing: { location: request.location, folder: locationFolder, files, ...(id === mainFolder.id && !request.pageToken ? { nextPageToken: "next" } : {}) } } } });
      return;
    }
    if (request.action === "link_files") {
      const firstAttempt = batches.length === 0;
      const selection = request.files as typeof batches[number];
      batches.push(selection);
      const failures = firstAttempt ? selection.filter(({ id }) => retryIds.includes(id)) : [];
      const links = await recordSelection(selection.filter(({ id }) => !failures.some((failed) => failed.id === id)));
      const results = [...links.results, ...failures.map(({ id }) => ({
        fileId: id, name: filesById.get(id)!.name, status: "failed", message: "Fichier momentanément indisponible.",
      }))];
      await route.fulfill({ json: { ok: true, data: { results, uploads: links.uploadId ? [links.uploadId] : [] } } });
      return;
    }
    throw new Error(`Unexpected Drive action: ${request.action}`);
  });
  await app.open(`/dashboard/affaires/${ids.projectId}`);
  await screen.getByRole("button", "Choisir dans Drive", { exact: true }).click();
  await screen.getByRole("checkbox", "Sélectionner le dossier Projet", { exact: true }).click();
  await expect(screen.getByText("45 fichiers sélectionnés", { exact: true })).toBeVisible();
  await expect(screen.getByText(/1 fichier.*ignoré/)).toBeVisible();
  await screen.getByRole("checkbox", "Sélectionner le dossier Autre", { exact: true }).click();
  await expect(screen.getByText("65 fichiers sélectionnés", { exact: true })).toBeVisible();
  await expect(screen.getByText("Réduisez la sélection à 64 fichiers avant de la lier.", { exact: true })).toBeVisible();
  await expect(screen.getByRole("button", "Lier à l’affaire", { exact: true })).toBeDisabled();
  await screen.getByRole("checkbox", "Sélectionner le dossier Autre", { exact: true }).click();
  await screen.getByRole("button", "Ouvrir le dossier Projet", { exact: true }).click();
  await screen.getByRole("button", "Ouvrir le dossier Plans", { exact: true }).click();
  await screen.getByRole("button", "Lire Document Google", { exact: true }).click();
  const preview = screen.getByRole("dialog", "Document Google", { exact: true });
  await expect(preview.getByRole("img", "Document Google.pdf — page 1", { exact: true })).toBeVisible();
  await expect.poll(() => browser.evaluate(() => {
    const box = document.querySelector('canvas[aria-label="Document Google.pdf — page 1"]')
      ?.closest(".document-pdf-pages")?.getBoundingClientRect();
    return !!box && box.width > innerWidth * .9 && box.height > innerHeight * .65;
  })).toBe(true);
  const download = await browser.waitForDownload(() => preview.getByRole("link", "Télécharger le PDF", { exact: true }).click());
  expect(download.suggestedFilename).toBe("Document Google.pdf");
  expect(await readFile(await resolveDownload(download))).toEqual(Buffer.from(exportedPdf));
  expect(openedFiles).toEqual([account.id]);
  expect(batches).toHaveLength(0);
  await preview.getByRole("button", "Fermer", { exact: true }).click();
  await expect(screen.getByText("45 fichiers sélectionnés", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Lier à l’affaire", { exact: true }).click();
  await expect(screen.getByText("Liens enregistrés avec des fichiers à reprendre", { exact: true })).toBeVisible();
  expect((await store.readDriveLinks(access)).length).toBe(42);
  const briefId = await analyze(42, 42);
  expect([...fixture.downloads].sort()).toEqual(selectedFiles
    .filter(({ id }) => !retryIds.includes(id)).map(({ id }) => id).sort());
  fixture.downloads.length = 0;
  await screen.getByRole("button", "Reprendre les fichiers en échec", { exact: true }).click();
  await expect(screen.getByText("Vos fichiers sont liés à l’affaire", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Voir les documents de l’affaire", { exact: true }).click();

  expect(batches.map((batch) => batch.length)).toEqual([45, 3]);
  expect(batches[1].map(({ id }) => id).sort()).toEqual([...retryIds].sort());
  expect(batches[0].map(({ id, folderId }) => [id, folderId]).sort())
    .toEqual(selectedFiles.map(({ id, parents }) => [id, parents![0]]).sort());
  const replay = await recordSelection(batches[0]);
  expect(replay.uploadId).toBeNull();
  expect(replay.results.map(({ status }) => status)).toEqual(selectedFiles.map(() => "already_linked"));
  const persisted = await store.readDriveLinks(access);
  expect(persisted.map(({ source }) => [source.fileId, source.revision]).sort())
    .toEqual(selectedFiles.map(({ id }) => [id, "1"]).sort());
  expect(await analyze(3, 45)).toBe(briefId);
  // A plan may also be read to create its takeoff working copy.
  expect([...new Set(fixture.downloads)].sort()).toEqual([...retryIds].sort());
  await browser.reload();
  const workspace = await browser.evaluate(async (projectId) => {
    const response = await fetch(`/api/affaires/${projectId}/intake`);
    return { status: response.status, workspace: (await response.json()).data?.workspace };
  }, ids.projectId);
  expect(workspace.status).toBe(200);
  expect(workspace.workspace.briefDraft.receivedPieces).toHaveLength(45);
  expect(workspace.workspace.briefDraft.sources
    .filter((source: { blockKey: string }) => source.blockKey === "received_pieces")
    .map((source: { sourceDocumentId: string; sourceFileName: string }) => [source.sourceDocumentId, source.sourceFileName]).sort())
    .toEqual(persisted.map(({ documentId, source }) => [documentId, source.sourceName]).sort());
  const classified = await client.from("affaire_intake_documents")
    .select("tenant_id,mime_type,drive_connection_id,drive_file_id,classification_status,document_kind")
    .eq("project_id", ids.projectId).in("drive_file_id", retryIds);
  expect(classified.error).toBeNull();
  expect(classified.data).toEqual(expect.arrayContaining([
    expect.objectContaining({ drive_file_id: "file_7", classification_status: "classified", document_kind: "cctp" }),
    expect.objectContaining({ drive_file_id: "file_22", classification_status: "classified", document_kind: "dpgf" }),
    expect.objectContaining({ drive_file_id: "file_44", classification_status: "classified", document_kind: "plans" }),
  ]));

  const grant = await client.from("google_drive_connections").select("grant_version").eq("id", account.id).single();
  expect(grant.error).toBeNull();
  await fixture.simulateGoogle(filesById, bytesForFile, async (worker) => {
    await worker.disconnectDriveConnection(access.context, account.id, grant.data!.grant_version);
    const plan = classified.data!.find((document) => document.drive_file_id === "file_44")!;
    const read = await worker.readLinkedDriveDocument(plan).then(() => null, (error: unknown) => error);
    expect(read).toMatchObject({ code: "DRIVE_CONNECTION_REMOVED" });
  });
  expect(fixture.revoked()).toBe(true);
  await recordEvidence(army, "DRV03-folder-selection", {
    batches, openedFiles, persistedFileCount: persisted.length, briefId,
    briefPieceCount: workspace.workspace.briefDraft.receivedPieces.length, grantRevoked: fixture.revoked(),
    scope: "Simulated Drive and real local link, analysis and brief persistence, followed by simulated grant revocation.",
  });
});

armyTest("DRV01 Google Drive POC stays disabled until OAuth approval and links no documents", {
  session: "army", trace: "off", tags: ["critical", "google-drive", "local"], timeout: 120_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-DRV01`, title: "Dossier fictif Drive" }, army);
  await app.open(`/dashboard/affaires/${ids.projectId}`);
  // A fresh affaire offers Drive beside the computer in its next step; a press before hydration is lost.
  await waitForHydration(browser);
  await screen.getByRole("button", "Choisir dans Drive", { exact: true }).click();
  await expect(screen.getByText("Google Drive est indisponible sur cet environnement. Vous pouvez ajouter des fichiers depuis votre ordinateur.", { exact: true })).toBeVisible();
  await expect(screen.getByRole("link", "Ajouter un compte Google", { exact: true })).toHaveCount(0);
  const blocked = await browser.evaluate(async (projectId) => {
    const call = async (body: unknown) => {
      const response = await fetch(`/api/affaires/${projectId}/intake/google-drive`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      return { status: response.status, code: (await response.json()).error?.code };
    };
    const read = await fetch(`/api/affaires/${projectId}/intake/google-drive/files/plan_demo?connectionId=00000000-0000-4000-8000-000000000001`);
    const readError = await read.json();
    // Adding an account goes back to the affaire with an outcome code only.
    const start = await fetch(`/api/google-drive/oauth/start?returnTo=${encodeURIComponent(`/dashboard/affaires/${projectId}`)}`);
    return {
      read: { status: read.status, code: readError.error?.code },
      list: await call({ action: "list", connectionId: "00000000-0000-4000-8000-000000000001", location: { kind: "folder", folderId: "root" } }),
      // A browser-held Google token is no longer part of the contract.
      token: await call({ action: "list", folderId: "root", token: "fixture-disabled-no-credential" }),
      start: new URL(start.url).search,
    };
  }, ids.projectId);
  expect(blocked).toEqual({ read: { status: 503, code: "DRIVE_DISABLED" }, list: { status: 503, code: "DRIVE_DISABLED" }, token: { status: 400, code: "VALIDATION_ERROR" }, start: "?drive=disabled" });
  await browser.reload();
  await waitForHydration(browser);
  await screen.getByRole("button", "Choisir dans Drive", { exact: true }).click();
  await expect(screen.getByText("Fichiers Drive liés à l’affaire", { exact: true })).toHaveCount(0);
  expect((await readEstimate(browser, ids.versionId)).items).toEqual([]);
  await recordEvidence(army, "DRV01-drive-disabled", { ids, blocked, scope: "Real local HTTP/UI only; no Google access, OAuth or linked file." });
});


driveTest("DRV02 fictional Drive links persist under real RLS without any stored copy and stay listed across visits", {
  session: "army", trace: "off", tags: ["critical", "google-drive", "local"], timeout: 120_000,
}, async ({ app, screen, browser, army, ownDriveConnection }) => {
  const ui = { app, screen, browser, army };
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-DRV02`, title: "Liens Drive fictifs" }, army);
  const { client, userId } = await localClient();
  const project = await client.from("estimate_projects").select("id,tenant_id,name,user_id,is_archived")
    .eq("id", ids.projectId).single();
  expect(project.error).toBeNull();
  const store = await localDriveStore(army.runPrefix);
  const access = { context: { supabase: client, tenantId: project.data!.tenant_id, userId }, project: project.data! } as Parameters<typeof store.linkDriveFiles>[0];
  const wrongTenant = { ...access, context: { ...access.context, tenantId: "00000000-0000-4000-8000-000000000001" } };
  // A fictional account, saved as the OAuth callback does: through the service role, for the member
  // it verified. The member cannot register an account by name, read its sealed token or call the worker's read.
  const account = { p_tenant_id: project.data!.tenant_id, p_user_id: userId, p_google_account_id: `fixture_${army.runPrefix}`,
    p_email: "drive-fixture@example.invalid", p_display_name: "Compte Drive fictif", p_refresh_token_ciphertext: "v1.fixture.sealed.token" };
  expect((await client.rpc("save_google_drive_connection", account)).error?.code).toBe("42501");
  const server = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const saved = await server.rpc("save_google_drive_connection", account);
  expect(saved.error).toBeNull();
  const connectionId = saved.data as string;
  ownDriveConnection(connectionId);
  const tokenRead = await client.rpc("google_drive_connection_secret", { p_connection_id: connectionId });
  expect(tokenRead.error).not.toBeNull();
  expect((await client.from("google_drive_connections").select("id,email,status").eq("id", connectionId)).data)
    .toEqual([{ id: connectionId, email: "drive-fixture@example.invalid", status: "active" }]);
  const folder = { id: "fixture_folder", name: "Dossier Drive fictif" };
  const file = { id: "fixture_plan", name: "plan-poc-fictif.pdf", mimeType: "application/pdf", size: "2048", version: "1", parents: [folder.id] };
  const first = await store.linkDriveFiles(access, { connectionId, files: [{ file, folder }] });
  expect(first.results.map(({ fileId, status }) => ({ fileId, status }))).toEqual([{ fileId: file.id, status: "linked" }]);
  const upload = await client.from("affaire_intake_uploads").select("status,last_error").eq("id", first.uploadId!).single();
  expect(upload.data).toEqual({ status: "deposited", last_error: null });
  const documents = async () => (await client.from("affaire_intake_documents")
    .select("id,storage_path,upload_status,classification_status,analysis_launch_id,source_provider,drive_connection_id,drive_file_id,drive_folder_id,drive_folder_name,drive_revision,deleted_at")
    .eq("project_id", ids.projectId).order("created_at")).data!;
  const [linked] = await documents();
  expect(linked).toMatchObject({ storage_path: null, upload_status: "uploaded", classification_status: "awaiting_launch", analysis_launch_id: null, source_provider: "google_drive", drive_connection_id: connectionId,
    drive_file_id: file.id, drive_folder_id: folder.id, drive_folder_name: folder.name, drive_revision: "1", deleted_at: null });
  // Selecting the same file again links nothing more.
  const replay = await store.linkDriveFiles(access, { connectionId, files: [{ file, folder }] });
  expect(replay.uploadId).toBeNull();
  expect(replay.results.map(({ status }) => status)).toEqual(["already_linked"]);
  expect(await documents()).toHaveLength(1);
  const folderLink = await store.saveDriveFolderLink(access, connectionId, { id: folder.id, name: folder.name, mimeType: "application/vnd.google-apps.folder" });
  expect(folderLink).toMatchObject({ folderId: folder.id, folderName: folder.name, connectionId, url: `https://drive.google.com/drive/folders/${folder.id}` });
  expect(await store.readDriveLinks(wrongTenant)).toEqual([]);
  expect(await store.readDriveFolderLink(wrongTenant)).toBeNull();
  // Simulate only the version-check response. The dossier and its link still come from local RLS.
  let versionStatus: "unchanged" | "newer" = "unchanged";
  const versionChecks: unknown[] = [];
  await browser.route(`**/api/affaires/${ids.projectId}/intake/google-drive`, async (route) => {
    if (route.request.method !== "POST") return route.fallback();
    const request = JSON.parse(route.request.postData ?? "{}");
    if (request.action !== "check_version") return route.fallback();
    versionChecks.push(request);
    await route.fulfill({ json: { ok: true, data: { versionStatus } } });
  });
  // An uncertain Drive document can be opened from the review illustration before classification.
  expect((await client.from("affaire_intake_documents").update({ classification_status: "ambiguous", document_kind: "a_classer", confidence: 0.2 })
    .eq("project_id", ids.projectId)).error).toBeNull();
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${linked.id}#intake`);
  await expect(screen.getByRole("link", { name: `Ouvrir ${file.name} dans Google Drive`, exact: true }))
    .toHaveAttribute("href", `https://drive.google.com/file/d/${file.id}/view`);
  await expect(screen.getByText("Même version que dans le dossier.", { exact: true })).toBeVisible();
  await expect(screen.getByText("Nouvelle version dans Google Drive.", { exact: true })).toHaveCount(0);
  await screen.getByRole("dialog", "Documents du dossier", { exact: true }).getByRole("button", "Fermer", { exact: true }).click();
  versionStatus = "newer";
  // No worker runs here: settle the link as the classifier would once it has read the file in Drive.
  expect((await client.from("affaire_intake_documents").update({ classification_status: "classified", document_kind: "plans", confidence: 0.9 })
    .eq("project_id", ids.projectId)).error).toBeNull();
  // A Drive plan keeps one métré working copy, which the plan sync makes after reading the file with the
  // linker's account. No Google here: the member writes that copy as the sync does, a reservation then
  // its bytes, under the real RLS and Storage guards.
  const source = (await client.from("affaire_intake_documents").select("upload_id,classified_at,plan_copy_generation").eq("id", linked.id).single()).data!;
  const planSet = await client.from("plan_sets").insert({ tenant_id: project.data!.tenant_id, project_id: ids.projectId, name: "Plans import" }).select("id").single();
  expect(planSet.error).toBeNull();
  const copyId = randomUUID().replace(/^(.{14})4/, "$15");
  const copyPath = `${project.data!.tenant_id}/${planSet.data!.id}/${copyId}/plan-poc-fictif.pdf`;
  const copyBytes = new TextEncoder().encode("%PDF-1.4\n% copie de travail fictive\n%%EOF\n");
  expect((await client.from("plan_files").insert({ id: copyId, tenant_id: project.data!.tenant_id, plan_set_id: planSet.data!.id, file_path: copyPath,
    file_name: "plan-poc-fictif.pdf", file_type: "application/pdf", file_size_bytes: copyBytes.byteLength,
    metadata: { source: "affaire-intake", intake_document_id: linked.id, intake_upload_id: source.upload_id, intake_storage_path: null,
      intake_drive_file_id: file.id, intake_classified_at: source.classified_at, intake_generation: source.plan_copy_generation } })).error).toBeNull();
  expect((await client.storage.from("plan-files").upload(copyPath, copyBytes, { contentType: "application/pdf", upsert: false })).error).toBeNull();
  const hasStoredPlan = async () => (await server.rpc("affaire_has_stored_plan", { p_project_id: ids.projectId })).data;
  expect(await hasStoredPlan()).toBe(true);
  const openDriveLinks = async () => {
    await waitForHydration(browser);
    await screen.getByRole("button", { name: "Ouvrir les documents", exact: true }).click();
    const drawer = screen.getByRole("dialog", "Documents du dossier", { exact: true });
    await drawer.getByRole("button", { name: "Ajouter des fichiers", exact: true }).click();
    await screen.getByRole("menuitem", { name: "Google Drive", exact: true }).click();
    const drive = screen.getByRole("dialog", "Ajouter depuis Google Drive", { exact: true });
    await drive.getByText("Fichiers Drive liés à l’affaire", { exact: true }).click();
    return drive;
  };
  await app.open(`/dashboard/affaires/${ids.projectId}?view=overview`);
  // In the Drive dialog: the overview's « Pièces » card names the same file outside it.
  let drive = await openDriveLinks();
  await expect(drive.getByRole("link", file.name, { exact: true })).toHaveCount(1);
  await expect(drive.getByRole("link", folder.name, { exact: true })).toBeVisible();
  // Back on the affaire later: the link and the affaire's Drive folder are still there.
  await browser.reload();
  drive = await openDriveLinks();
  await expect(drive.getByRole("link", file.name, { exact: true })).toHaveCount(1);
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${linked.id}#intake`);

  await screen.getByRole("group", "Afficher les documents", { exact: true }).getByRole("button", /^Tous/).click();
  await expect(screen.getByRole("button", { name: `Détails de ${file.name}`, exact: true })).toHaveCount(1);
  await browser.evaluate(() => { document.querySelector("[data-document-id]")?.scrollIntoView({ block: "center" }); return true; });
  const preview = screen.getByRole("complementary", "Aperçu de la pièce sélectionnée", { exact: true });
  await expect(preview.getByRole("heading", file.name, { exact: true })).toBeVisible();
  await expect(preview.getByText("Nouvelle version dans Google Drive.", { exact: true })).toBeVisible();
  expect(versionChecks.length).toBeGreaterThanOrEqual(2);
  expect(versionChecks).toEqual(versionChecks.map(() => ({ action: "check_version", documentId: linked.id })));
  expect((await documents())[0]).toMatchObject({ drive_revision: "1", storage_path: null });
  const dossierScreenshot = await relativeOutputPath(await app.screenshot("TI652-dossier-drive-links"));
  await screen.getByRole("button", { name: `Détails de ${file.name}`, exact: true }).click();
  await screen.getByText("Fichier dans Google Drive", { exact: true }).click();
  await expect(screen.getByRole("dialog", "Document et détails", { exact: true }).getByRole("link", file.name, { exact: true }))
    .toHaveAttribute("href", `https://drive.google.com/file/d/${file.id}/view`);
  await expect(screen.getByText("Le fichier reste dans Google Drive. MergeOne conserve son lien et peut garder une copie pour le métré ou l’import DPGF. Une modification dans Drive n’est pas réanalysée automatiquement.", { exact: true })).toBeVisible();
  await expect(screen.getByText("Pour le métré, un plan PDF lié garde une copie de travail, retirée avec le lien.", { exact: true })).toBeVisible();
  const linkScreenshot = await relativeOutputPath(await app.screenshot("TI652-document-drive-link"));
  await screen.getByRole("button", { name: "Retirer le lien", exact: true }).click();
  await expect(screen.getByText(`Le lien vers « ${file.name} » sera retiré du dossier de l’affaire, avec la copie de travail du plan pour le métré. Le fichier reste dans Google Drive. Les lignes de chiffrage et les références historiques existantes restent conservées.`, { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Annuler", exact: true }).click();
  expect((await documents())[0].deleted_at).toBeNull();
  await screen.getByRole("button", { name: "Retirer le lien", exact: true }).click();
  await screen.getByRole("button", { name: "Confirmer le retrait", exact: true }).click();
  // The removal refreshes the dossier before the dialog closes; the hidden page behind it proves nothing.
  await expect.poll(async () => Boolean((await documents())[0].deleted_at)).toBe(true);
  await expect(screen.getByText("Retirer ce lien Google Drive de l’affaire ?", { exact: true })).toHaveCount(0);
  await expect(screen.getByRole("button", { name: `Détails de ${file.name}`, exact: true })).toHaveCount(0);
  const [tombstone] = await documents();
  expect(tombstone).toMatchObject({ storage_path: null, upload_status: "rejected", drive_file_id: file.id });
  expect(tombstone.deleted_at).toBeTruthy();
  expect(await store.readDriveLinks(access)).toEqual([]);
  // The working copy went with the link: neither its row nor its bytes remain, and the plan no longer counts.
  expect((await client.from("plan_files").select("id").eq("id", copyId)).data).toEqual([]);
  expect((await client.storage.from("plan-files").download(copyPath)).data).toBeNull();
  expect(await hasStoredPlan()).toBe(false);
  let foreignMessage = "";
  try { await store.deleteIntakeDocumentCopy(wrongTenant, linked.id); } catch (error) { foreignMessage = (error as Error).message; }
  expect(foreignMessage).toBe("Document introuvable dans cette affaire. Actualisez le dossier.");
  // The same Drive file can be linked again after its removal: a new piece, still without a copy.
  const relinked = await store.linkDriveFiles(access, { connectionId, files: [{ file, folder }] });
  expect(relinked.results.map(({ status }) => status)).toEqual(["linked"]);
  expect((await documents()).filter((document) => !document.deleted_at)).toMatchObject([{ storage_path: null, drive_file_id: file.id }]);
  // The dossier DPGF import reads a Drive piece on the server: with Drive off it says so, a removed link is gone.
  const relinkedId = (await documents()).find((document) => !document.deleted_at)!.id;
  expect((await client.from("affaire_intake_documents").update({ classification_status: "classified", document_kind: "dpgf", confidence: 0.9 })
    .eq("id", relinkedId)).error).toBeNull();
  const dpgfRead = await browser.evaluate(async ({ projectId, live, removed }) => {
    const read = async (documentId: string) => {
      const response = await fetch(`/api/affaires/${projectId}/intake/files/${documentId}`, { cache: "no-store" });
      return { status: response.status, cache: response.headers.get("cache-control"), code: (await response.json()).error?.code ?? null };
    };
    return { live: await read(live), removed: await read(removed) };
  }, { projectId: ids.projectId, live: relinkedId, removed: linked.id });
  expect(dpgfRead).toEqual({ live: { status: 503, cache: "private, no-store", code: "DRIVE_DISABLED" },
    removed: { status: 404, cache: "private, no-store", code: "NOT_FOUND" } });
  // Removing the account keeps the affaire's pieces, which then name no account.
  expect((await client.from("google_drive_connections").delete().eq("id", connectionId)).error).toBeNull();
  expect((await store.readDriveLinks(access)).map(({ source }) => source.connectionAvailable)).toEqual([false]);
  expect((await readEstimate(browser, ids.versionId)).items).toEqual([]);
  await recordEvidence(army, "DRV02-drive-links", { ids, documentIds: (await documents()).map((document) => document.id),
    dossierScreenshot, linkScreenshot, noStoredCopy: true, replayLinksOnce: true, folderRemembered: true, removalConfirmedInUi: true, relinkAfterRemoval: true, dpgfRead,
    versionNotice: { simulatedResponses: ["unchanged", "newer"], documentId: linked.id, savedVersion: "1" },
    planWorkingCopy: { countedAsPlan: true, removedWithLink: true },
    boundary: "Real local RLS and HTTP/UI. Fictional Drive metadata and sealed token; no Google or OAuth, no worker read (classification settled under owner RLS); the métré working copy is written by the member as the plan sync does, without a Drive read." });
});
