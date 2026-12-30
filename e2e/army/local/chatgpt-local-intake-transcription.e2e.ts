import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { PDFDocument, PDFName, StandardFonts, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState } from "pdf-lib";
import { afterAll, beforeAll } from "@e2e-dev/web";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { LOCAL_RUNTIME_ACTIONS } from "../../../scripts/tester-army/local-runtime-build.mjs";
import { expect } from "e2e";

import { createEstimateViaWizard, recordEvidence } from "../critical/fixtures";
import { localDriveStore } from "../critical/google-drive-local-store";
import { hydratedUi, signIn } from "../critical/hydration-support";
import {
  chatGptLocalServer,
  isAbsorbedClientAbort,
  localChatGptClient,
  openProjectAssistant,
  writeDecisionsControl,
  writePlanFixture,
  type ChatGptLiveProbe,
  type ChatGptLocalServer,
} from "./chatgpt-local-journey-support";
import { createLocalChatGptOwner } from "./chatgpt-server-support";
import { querySql } from "./calculation-gate-support";
import { callServerAction, serverActionId } from "./engine-v3-creators-support";
import { makeOwnedDirector } from "./automatic-start-support";
import { createIntakePlanActions, DEV_SERVER_WORK, prepareIntakeBrief, validateIntakeDocument, waitForIntakeLaunchToClose } from "./chatgpt-local-intake-support";

// Dossier documents, their classification and transcription, and the assistant that reads them.
const server = chatGptLocalServer();
let serverState: ChatGptLocalServer;
const { signInAs } = createIntakePlanActions(() => serverState);
let localOrigin: string;
let fixtureStore: string | undefined;
let liveProbe: ChatGptLiveProbe | null = null;
let transportLog: string;
let recoverySecret: string;
let decisionsControl: string;
let fixtureEmail: string;
const localClient = () => localChatGptClient(fixtureEmail);
const setDecisionsControl = (input: Parameters<typeof writeDecisionsControl>[1]) => writeDecisionsControl(decisionsControl, input);
/** Writes the owner's temporary ChatGPT profile unless a test of this file already left one. */
async function preparePlanFixture(unsetPreferences = false) {
  if (fixtureStore) return false;
  fixtureStore = await writePlanFixture(fixtureEmail, liveProbe, unsetPreferences);
  return true;
}

async function fixturePlanChoice() {
  const { selectedId, profiles } = JSON.parse(await readFile(fixtureStore!, "utf8")) as {
    selectedId: string;
    profiles: Array<{ id: string; clientId: string; subject: string; model: string; authorizationId?: string; idToken?: string; reasoningEffort: string | null }>;
  };
  const profile = profiles.find(({ id }) => id === selectedId)!;
  const signedIn = profile.idToken ?? `${profile.clientId}:${profile.subject}`;
  const grant = profile.authorizationId ?? `legacy:${createHash("sha256").update(`${profile.id}:${signedIn}`).digest("hex")}`;
  return { source: "chatgpt_plan", model: profile.model, effort: profile.reasoningEffort,
    expectedConnectionId: createHash("sha256").update(JSON.stringify([profile.id, grant])).digest("hex") };
}

beforeAll(async () => {
  serverState = await server.start();
  ({ origin: localOrigin, email: fixtureEmail, liveProbe, transportLog, recoverySecret, decisionsControl } = serverState);
});

afterAll(() => server.stop(fixtureStore));

/** A disconnected Drive piece in a closed release 0.9.0 lot, on the owned stack. */
async function historicalDriveLink(projectId: string, lotId: string, abandoned: boolean) {
  const { client, userId } = await localClient();
  const project = (await client.from("estimate_projects").select("id,tenant_id,name,user_id,is_archived").eq("id", projectId).single()).data!;
  const file = { id: randomUUID(), name: "Notice Drive.txt", mimeType: "text/plain", size: "24", version: "1" };
  const [connectionId] = await querySql(`select public.save_google_drive_connection('${project.tenant_id}','${userId}',
    'army-historical','army@example.invalid','ARMY Drive','v1.fixture.sealed.token')`);
  await querySql(`insert into public.affaire_intake_documents
    (upload_id,created_by,file_name,mime_type,source_provider,drive_file_id,classification_status,upload_status,issues,updated_at)
    values ('${lotId}','${userId}','Notice Drive.txt','text/plain','google_drive','${file.id}','failed','uploaded',
      ${abandoned ? "array['Analyse IA en cours.', 'Lecture interrompue.']" : "array[]::text[]"}, clock_timestamp() - interval '24 hours')`);
  const store = await localDriveStore(file.id);
  const access = { context: { supabase: client, tenantId: project.tenant_id, userId }, project } as Parameters<typeof store.linkDriveFiles>[0];
  return { file, connectionId, attach: () => store.linkDriveFiles(access, { connectionId, files: [{ file }] }) };
}


test("INTBRIEF01 a held brief cannot restore a removed plan or overwrite a corrected category", {
  tags: ["critical", "local", "chatgpt", "intake"], session: "army", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  if (liveProbe || !await preparePlanFixture()) throw new Error("A fictional ChatGPT account is required.");
  try {
    await setDecisionsControl({ holdIntakeBrief: true });
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const prefix = `ARMY-brief-race-${Date.now()}`;
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Pièces pendant la génération" },
      { runPrefix: prefix, projectName: prefix, ownedEstimates: [] });
    const { client } = await localClient();
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
    await mkdir(directory, { recursive: true });
    const files = [];
    for (const name of ["Retirer.pdf", "Conserver.pdf"]) {
      const pdf = await PDFDocument.create();
      pdf.addPage().drawText(name + " - Document ARMY fictif de plomberie pour les essais de pression et la verification des vannes.");
      const file = path.join(directory, name);
      await writeFile(file, await pdf.save());
      files.push(file);
    }
    const sentBriefs = async () => (await readFile(transportLog, "utf8")).split("\n").filter(Boolean)
      .map(line => JSON.parse(line)).filter(entry => entry.inputKind === "intake-brief").length;
    const before = await sentBriefs();
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
    await browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first().setInputFiles(files);
    await expect(screen.getByText("2 pièces à classer", { exact: true }).first()).toBeVisible(DEV_SERVER_WORK);
    await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
    await expect.poll(async () => (await client.from("affaire_intake_documents").select("id")
      .eq("project_id", ids.projectId).in("classification_status", ["classified", "ambiguous"])).data?.length, DEV_SERVER_WORK)
      .toBe(2);
    await waitForIntakeLaunchToClose(client, ids.projectId);
    await validateIntakeDocument(screen, "Conserver.pdf", "annexes");
    await validateIntakeDocument(screen, "Retirer.pdf", "annexes");
    await expect.poll(async () => (await client.from("affaire_intake_documents").select("classification_source")
      .eq("project_id", ids.projectId)).data?.map(piece => piece.classification_source), DEV_SERVER_WORK).toEqual(["manual", "manual"]);
    expect(await sentBriefs()).toBe(before);
    await prepareIntakeBrief(screen);
    await expect.poll(sentBriefs, DEV_SERVER_WORK).toBe(before + 1);
    const launch = await client.from("affaire_intake_uploads").select("id").eq("project_id", ids.projectId)
      .eq("status", "launch_processing").single();
    expect(launch.error).toBeNull();
    const launchId = launch.data!.id;
    const rows = await client.from("affaire_intake_documents").select("id,file_name")
      .eq("project_id", ids.projectId).order("file_name");
    expect(rows.error).toBeNull();
    const [keep, remove] = rows.data!;
    expect([keep.file_name, remove.file_name]).toEqual(["Conserver.pdf", "Retirer.pdf"]);
    const change = await callServerAction(browser, await serverActionId("reclassifyAffaireDocument", LOCAL_RUNTIME_ACTIONS),
      { projectId: ids.projectId, documentId: keep.id, category: "cctp" });
    expect(change).toMatchObject({ status: 200, digest: null });
    const deletion = await callServerAction(browser, await serverActionId("deleteAffaireIntakeDocument", LOCAL_RUNTIME_ACTIONS),
      { projectId: ids.projectId, documentId: remove.id });
    expect(deletion).toMatchObject({ status: 200, digest: null });
    const brief = async () => {
      const row = await client.from("affaire_briefs").select("received_pieces,affaire_brief_source_links(source_document_id)")
        .eq("project_id", ids.projectId).maybeSingle();
      if (row.error) throw new Error("Unable to read the brief on the owned backend.");
      return row.data ? { pieces: row.data.received_pieces, sources: [...new Set(row.data.affaire_brief_source_links.map(link => link.source_document_id))] } : null;
    };
    const expected = { pieces: ["CCTP · Conserver.pdf"], sources: [keep.id] };
    expect(await brief()).toBeNull();
    await setDecisionsControl({});
    await expect.poll(async () => {
      const lot = await client.from("affaire_intake_uploads").select("status").eq("id", launchId).single();
      // Observe the publication of the held response before any recovery can repair it.
      if (lot.data?.status !== "launch_processing" && lot.data?.status !== "launch_queued") expect(await brief()).toEqual(expected);
      if (lot.data?.status === "launch_queued") {
        await querySql(`update public.affaire_intake_uploads set next_retry_at=clock_timestamp() where id='${launchId}' and status='launch_queued';`);
        await fetch(new URL("/api/internal/workflows/recover", localOrigin), { headers: { authorization: `Bearer ${recoverySecret}` } });
      }
      return lot.data?.status;
    }, DEV_SERVER_WORK).toMatch(/^(ready|partial_failure)$/);
    expect(await brief()).toEqual(expected);
  } finally {
    await setDecisionsControl({});
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

test("INTBRIEF02 a historical lot finishing after an explicit launch keeps the newer brief and both sources", {
  tags: ["critical", "local", "chatgpt", "intake"], session: "army", timeout: 180_000,
}, async ({ app, screen, browser }) => {
  if (liveProbe || !await preparePlanFixture()) throw new Error("A fictional plan is required.");
  const sweep = () => fetch(new URL("/api/internal/workflows/recover", localOrigin), { headers: { authorization: `Bearer ${recoverySecret}` } });
  let oldWorker: Promise<Response> | undefined;
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const name = `ARMY-brief-race-history-${Date.now()}`;
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const { projectId } = await createEstimateViaWizard(ui, { projectName: name, title: name },
      { runPrefix: name, projectName: name, ownedEstimates: [] });
    const { client, userId } = await localClient();
    const uploadId = crypto.randomUUID(), docId = crypto.randomUUID();
    await querySql(`insert into public.affaire_intake_uploads(id, project_id, tenant_id, created_by, status)
      select '${uploadId}',id,tenant_id,'${userId}','queued' from public.estimate_projects where id='${projectId}';
      insert into public.affaire_intake_documents(id,upload_id,project_id,tenant_id,created_by,file_name,mime_type,
        upload_status,classification_status,document_kind,classification_source)
      select '${docId}','${uploadId}',id,tenant_id,'${userId}','Notice historique.txt','text/plain',
        'uploaded','classified','cctp','manual' from public.estimate_projects where id='${projectId}';`);
    const sent = async () => (await readFile(transportLog, "utf8")).split("\n").filter(Boolean)
      .map(line => JSON.parse(line)).filter(row => row.inputKind === "intake-brief").length;
    const before = await sent();
    await setDecisionsControl({ holdIntakeBrief: true });
    oldWorker = sweep();
    await expect.poll(sent, DEV_SERVER_WORK).toBe(before + 1);
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    await ui.screen.getByRole("button", "Ajouter des pièces", { exact: true }).click();
    await ui.screen.getByRole("dialog", "Ajouter des documents", { exact: true })
      .getByLabel("Ajouter des pièces à l'affaire", { exact: true }).setInputFiles(path.resolve("e2e/fixtures/sample-plan.pdf"));
    await expect.poll(async () => (await client.from("affaire_intake_documents").select("upload_status")
      .eq("project_id", projectId).eq("file_name", "sample-plan.pdf").single()).data?.upload_status, DEV_SERVER_WORK).toBe("uploaded");
    await browser.reload();
    await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
    await expect.poll(async () => (await client.from("affaire_intake_documents").select("classification_status")
      .eq("project_id", projectId).eq("file_name", "sample-plan.pdf").single()).data?.classification_status, DEV_SERVER_WORK).toBe("classified");
    await waitForIntakeLaunchToClose(client, projectId);
    await validateIntakeDocument(screen, "sample-plan.pdf", "plans");
    await prepareIntakeBrief(screen);
    const brief = async () => (await client.from("affaire_briefs").select("id,upload_id,summary,received_pieces,updated_at,affaire_brief_source_links(source_document_id)")
      .eq("project_id", projectId).single()).data;
    await expect.poll(async () => (await brief())?.received_pieces, DEV_SERVER_WORK)
      .toEqual(["CCTP · Notice historique.txt", "Plans · sample-plan.pdf"]);
    const published = await brief();
    expect(published?.upload_id).not.toBe(uploadId);
    expect(new Set(published?.affaire_brief_source_links.map(row => row.source_document_id)).size).toBe(2);
    await setDecisionsControl({});
    await oldWorker;
    await expect.poll(async () => {
      await querySql(`update public.affaire_intake_uploads set next_retry_at=clock_timestamp() where id='${uploadId}' and status='queued'`);
      await sweep();
      return (await client.from("affaire_intake_uploads").select("status").eq("id",uploadId).single()).data?.status;
    }, DEV_SERVER_WORK).toBe("ready");
    expect(await brief()).toEqual(published);
    expect(await sent()).toBe(before + 2);
  } finally {
    await setDecisionsControl({});
    await oldWorker;
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

// Only the second member has a fictional ChatGPT plan. Recovery has no browser session.
test("INTOCR01 a recovered launch reads an image and a scanned PDF on the member who pressed and shows unverified text", {
  tags: ["critical", "local", "chatgpt", "intake"], session: "army", timeout: 300_000,
}, async ({ app, screen, browser }) => {
  if (liveProbe) throw new Error("INTOCR01 uses only the fictional provider transport fixture.");
  const { client, userId: depositor } = await localClient();
  const payer = await createLocalChatGptOwner();
  await makeOwnedDirector(depositor, payer.userId);
  await querySql(`update public.tenant_memberships set role='admin' where user_id='${payer.userId}' and is_default;`);
  const payerStore = await writePlanFixture(payer.email, null, false);
  await setDecisionsControl({ transcriptionModel: true, holdClassification: true });
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const prefix = `ARMY-transcription-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Lecture après reprise" }, army);

    // Fictional pieces: a 1×1 PNG « photo », and a two-page PDF whose first page has its text and whose second is a scan.
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
    await mkdir(directory, { recursive: true });
    const imagePath = path.join(directory, "bon-livraison-ARMY.png");
    await writeFile(imagePath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAW9JTswAAAABJRU5ErkJggg==", "base64"));
    const scanned = await PDFDocument.create();
    const font = await scanned.embedFont(StandardFonts.Helvetica);
    scanned.addPage([595, 842]).drawText("CCTP ARMY fictif - page texte : article 6, essais de pression a 10 bar.", { x: 40, y: 760, size: 11, font });
    const raster = scanned.context.register(scanned.context.flateStream(new Uint8Array((400 / 8) * 400).fill(0x55), {
      Type: "XObject", Subtype: "Image", Width: 400, Height: 400, ColorSpace: "DeviceGray", BitsPerComponent: 1,
    }));
    const scanPage = scanned.addPage([595, 842]);
    scanPage.node.setXObject(PDFName.of("Im0"), raster);
    scanPage.pushOperators(pushGraphicsState(), concatTransformationMatrix(500, 0, 0, 500, 47, 171), drawObject("Im0"), popGraphicsState());
    const pdfPath = path.join(directory, "CCTP-scan-ARMY.pdf");
    await writeFile(pdfPath, await scanned.save());

    const readTransport = async () => (await readFile(transportLog, "utf8")).trim().split("\n").filter(Boolean)
      .map((entry) => JSON.parse(entry) as Record<string, unknown>).filter((entry) => !isAbsorbedClientAbort(entry));
    const before = (await readTransport()).length;
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
    await browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first().setInputFiles([imagePath, pdfPath]);
    await expect(screen.getByText("2 pièces à classer", { exact: true }).first()).toBeVisible();
    expect((await readTransport()).slice(before).filter(entry => entry.task === "transcription")).toEqual([]);
    await signInAs({ app, screen, browser }, payer.email);
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
    await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
    const batch = () => client.from("affaire_intake_uploads").select("id,created_by,status,attempt_count,launch_read_scans")
      .eq("project_id", ids.projectId).not("launch_read_scans", "is", null).single();
    await expect.poll(async () => (await batch()).data, DEV_SERVER_WORK).toMatchObject({
      created_by: payer.userId, status: "launch_processing", attempt_count: 1, launch_read_scans: true,
    });
    const launchId = (await batch()).data!.id;
    const late = await browser.evaluate(async ({ projectId, content }) => {
      const form = new FormData();
      form.set("files", new File([new Uint8Array(content)], "livraison-tardive.png", { type: "image/png" }));
      const response = await fetch(`/api/affaires/${projectId}/intake/files`, { method: "POST", body: form });
      if (!response.ok) throw new Error(`Second deposit failed: ${response.status}`);
      return (await response.json()).data.files[0].documentId as string;
    }, { projectId: ids.projectId, content: [...await readFile(imagePath), 0] });
    const second = await client.rpc("start_affaire_intake_analysis", { p_project_id: ids.projectId, p_read_scans: false });
    expect(second.data).toEqual([{ outcome: "already_running", launch_id: launchId, piece_count: 0 }]);
    await expect.poll(async () => (await readTransport()).slice(before)
      .filter(entry => entry.inputKind === "intake-classification").map(entry => entry.sourceFormat),
      DEV_SERVER_WORK).toEqual(["image"]);
    // Lose the original worker while its provider is held. The sweep uses only the saved payer and reading choice.
    await querySql(`update public.affaire_intake_uploads set processing_lease_expires_at=clock_timestamp()-interval '1 second'
      where project_id='${ids.projectId}' and id='${launchId}' and status='launch_processing' and attempt_count=1;`);
    // Interrupt the second worker only at its final write, after it has persisted the readings.
    await querySql(`create function public.army_hold_intake_close() returns trigger language plpgsql as $$
      begin raise exception 'ARMY interrupted before closing its launch'; end; $$;
      create trigger army_hold_intake_close before update on public.affaire_intake_uploads
      for each row when (old.id='${launchId}' and old.attempt_count=2 and new.status in ('ready','partial_failure'))
      execute function public.army_hold_intake_close();`);
    await setDecisionsControl({ transcriptionModel: true });
    const sweep = () => fetch(new URL("/api/internal/workflows/recover", localOrigin), {
      headers: { authorization: `Bearer ${recoverySecret}` },
    });
    try {
      expect((await sweep()).status).toBe(200);
      expect((await batch()).data).toMatchObject({ status: "launch_queued", attempt_count: 2, created_by: payer.userId, launch_read_scans: true });
    } finally {
      await querySql("drop trigger army_hold_intake_close on public.affaire_intake_uploads; drop function public.army_hold_intake_close();");
    }
    const brief = async () => {
      const result = await client.from("affaire_briefs").select("id,last_generated_at,summary").eq("project_id", ids.projectId).maybeSingle();
      if (result.error) throw new Error(`Owned brief read failed: ${result.error.code}`);
      return result.data;
    };
    expect(await brief()).toBeNull();
    const callsAfterClassification = (await readTransport()).length;
    await querySql(`update public.affaire_intake_uploads set next_retry_at=clock_timestamp() where id='${launchId}' and status='launch_queued';`);
    // The bounded scheduler can finish scanning its current page before it returns to this launch.
    await expect.poll(async () => {
      expect((await sweep()).status).toBe(200);
      return (await batch()).data;
    }, DEV_SERVER_WORK).toMatchObject({ status: expect.stringMatching(/^(ready|partial_failure)$/), attempt_count: 3 });
    expect(await brief()).toBeNull();
    expect((await readTransport()).length).toBe(callsAfterClassification);

    const documents = async () => {
      const result = await client.from("affaire_intake_documents").select("id,file_name").eq("project_id", ids.projectId);
      if (result.error) throw new Error(`Owned intake read failed: ${result.error.code}`);
      return result.data;
    };
    // The readings of this affaire's pieces only: the account's other journeys leave theirs (a scanned sample plan that
    // the fixture's account cannot read with GPT-6.3 Astra outside this journey).
    const transcriptions = async () => {
      const result = await client.from("affaire_intake_document_transcriptions")
        .select("document_id,status,pages,pages_needed,pages_skipped,model,reasoning_effort,prompt_version,error_code,source_sha256")
        .in("document_id", (await documents()).map((piece) => piece.id));
      if (result.error) throw new Error(`Owned transcription read failed: ${result.error.code}`);
      return result.data;
    };
    await expect.poll(async () => (await transcriptions()).length, { timeout: 120_000 }).toBe(2);
    const pieces = await documents();
    const image = pieces.find((piece) => piece.file_name === "bon-livraison-ARMY.png")!;
    const pdf = pieces.find((piece) => piece.file_name === "CCTP-scan-ARMY.pdf")!;
    const rows = await transcriptions();
    const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    expect(rows.find((row) => row.document_id === image.id)).toEqual({ document_id: image.id, status: "completed",
      pages: [{ page: 1, text: "BON DE LIVRAISON ARMY\nTube cuivre DN20 | 12 m\nRéf. [illisible]", illegible: 1 }],
      pages_needed: 1, pages_skipped: 0, model: "gpt-6.3-astra", reasoning_effort: "high", prompt_version: "intake-transcription-v1",
      error_code: null, source_sha256: sha(await readFile(imagePath)) });
    expect(rows.find((row) => row.document_id === pdf.id)).toEqual({ document_id: pdf.id, status: "completed",
      pages: [{ page: 2, text: "Article 7 (page scannée) : vanne d'isolement DN20 | 4 u", illegible: 0 }],
      pages_needed: 1, pages_skipped: 0, model: "gpt-6.3-astra", reasoning_effort: "high", prompt_version: "intake-transcription-v1",
      error_code: null, source_sha256: sha(await readFile(pdfPath)) });

    // Two readings reached the plan: the image whole at a high detail, and the scanned page 2 alone; never page 1.
    const launchCalls = (await readTransport()).slice(before);
    // Open recovery follow-up: a call sent before its receipt is persisted can be billed twice.
    expect(launchCalls.filter(entry => entry.inputKind === "intake-classification")
      .map(entry => entry.sourceFormat)).toEqual(["image", "image", "pdf"]);
    const sent = launchCalls.filter(entry => entry.task === "transcription");
    expect(sent.map(({ inputKind, detail, page, model, reasoningEffort }) => ({ inputKind, detail, page, model, reasoningEffort }))
      .sort((left, right) => String(left.inputKind).localeCompare(String(right.inputKind)))).toEqual([
      { inputKind: "image", detail: "high", page: null, model: "gpt-6.3-astra", reasoningEffort: "high" },
      { inputKind: "pdf", detail: undefined, page: "2", model: "gpt-6.3-astra", reasoningEffort: "high" },
    ]);
    expect((await readTransport()).filter((entry) => entry.provider === "forbidden")).toEqual([]);

    // Under the piece, the reading is labelled as unverified, with the passage it could not read marked.
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${image.id}#intake`);
    const preview = screen.getByRole("complementary", "Aperçu de la pièce sélectionnée", { exact: true });
    const panel = preview.getByTestId("document-transcription");
    await expect(panel).toHaveAttribute("data-status", "completed", DEV_SERVER_WORK);
    await expect(panel.getByText("Non vérifiée", { exact: true })).toBeVisible();
    await panel.getByText("Transcription automatique", { exact: true }).click();
    await expect(panel.getByText(/Tube cuivre DN20 \| 12 m/)).toBeVisible();
    await expect(panel.getByText(/1 passage non lu avec certitude/)).toBeVisible();
    await expect(panel.getByText("[illisible]", { exact: true })).toBeVisible();
    const screenshot = await app.screenshot("intake-transcription-image");
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${pdf.id}#intake`);
    const pdfPanel = preview.getByTestId("document-transcription");
    await expect(pdfPanel).toHaveAttribute("data-status", "completed", DEV_SERVER_WORK);
    await pdfPanel.getByText("Transcription automatique", { exact: true }).click();
    await expect(pdfPanel.getByRole("region", "Page 2", { exact: true })).toContainText("vanne d'isolement DN20 | 4 u");
    await expect(pdfPanel.getByText(/page texte/)).toHaveCount(0);

    const waiting = await client.from("affaire_intake_documents").select("analysis_launch_id,classification_status").eq("id", late).single();
    expect(waiting.data).toEqual({ analysis_launch_id: null, classification_status: "awaiting_launch" });
    // A launch committed before its worker ran. The depositor connects a plan after launching without readings.
    const next = await client.rpc("start_affaire_intake_analysis", { p_project_id: ids.projectId, p_read_scans: false });
    expect(next.data).toEqual([{ outcome: "launched", piece_count: 1, launch_id: expect.any(String) }]);
    const nextId = next.data![0].launch_id;
    const beforeReconnection = (await readTransport()).length;
    fixtureStore = await writePlanFixture(fixtureEmail, null, false);
    const nextSweep = await fetch(new URL("/api/internal/workflows/recover", localOrigin), {
      headers: { authorization: `Bearer ${recoverySecret}` },
    });
    expect(nextSweep.status).toBe(200);
    const closed = await client.from("affaire_intake_uploads").select("status,launch_read_scans,created_by").eq("id", nextId).single();
    expect(closed.data).toMatchObject({ status: expect.stringMatching(/^(ready|partial_failure)$/), launch_read_scans: false, created_by: depositor });
    const lateReading = await client.from("affaire_intake_document_transcriptions").select("status").eq("document_id", late);
    expect(lateReading.error).toBeNull();
    expect(lateReading.data).toEqual([]);
    expect((await readTransport()).slice(beforeReconnection)
      .filter(entry => entry.inputKind === "intake-classification" || entry.task === "transcription")).toEqual([]);
    expect((await readTransport()).slice(before).filter(entry => entry.task === "transcription")).toHaveLength(2);

    await recordEvidence(army, "intake-transcription", { ids, imageId: image.id, pdfId: pdf.id, transcribedPages: { image: [1], pdf: [2] },
      model: "gpt-6.3-astra", reasoningEffort: "high", providerRequests: sent.length, provider: "chatgpt-fixture", screenshot,
      boundary: "Owned ephemeral backend, fictional PNG and PDF, simulated ChatGPT transport; no client document or live inference." });
  } finally {
    await setDecisionsControl({});
    await rm(payerStore, { force: true });
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

for (const unavailableAt of ["classification", "transcription", "lease expiry"] as const) {
  const scenario = unavailableAt === "lease expiry" ? "an expired lease stops before the next source or publication"
    : `an unreadable second image at ${unavailableAt} leaves the third reading and brief available`;
  test(`INTSOURCE01 ${scenario}`, {
    tags: ["critical", "local", "chatgpt", "intake"], session: "army", timeout: 180_000,
  }, async ({ app, screen, browser }) => {
    if (liveProbe || !await preparePlanFixture()) throw new Error("Fictional source failure requires the local transport.");
    try {
      await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
      const prefix = `ARMY-brief-race-source-${unavailableAt}-${Date.now()}`;
      const ui = hydratedUi({ app, screen, browser }, localOrigin);
      const { projectId } = await createEstimateViaWizard(ui, { projectName: prefix, title: "Trois images" },
        { runPrefix: prefix, projectName: prefix, ownedEstimates: [] });
      const { client } = await localClient();
      const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
      await mkdir(directory, { recursive: true });
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAW9JTswAAAABJRU5ErkJggg==", "base64");
      const files = [1, 2, 3].map(n => path.join(directory, `Photo ${n}.png`));
      await Promise.all(files.map((file, index) => writeFile(file, Buffer.concat([png, Buffer.from([index])]))));
      await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
      await browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first().setInputFiles(files);
      await expect(screen.getByText("3 pièces à classer", { exact: true }).first()).toBeVisible();
      const documents = async () => {
        const { data, error } = await client.from("affaire_intake_documents")
          .select("id,file_name,storage_path,classification_status,analysis_completed_at,issues")
          .eq("project_id", projectId).order("created_at").order("id");
        if (error) throw error;
        return data;
      };
      const [first, second, third] = await documents();
      const removeOriginal = async () => {
        const { data, error } = await client.storage.from("affaire-intake").remove([second.storage_path!]);
        expect(error).toBeNull();
        expect(data).toHaveLength(1);
      };
      const reads = async () => (await readFile(transportLog, "utf8")).split("\n").filter(Boolean)
        .map(line => JSON.parse(line)).filter(row => row.task === "transcription").length;
      const before = await reads();
      if (unavailableAt === "classification") await removeOriginal();
      await setDecisionsControl({ transcriptionModel: true, holdTranscription: unavailableAt !== "classification" });
      if (unavailableAt === "lease expiry") {
        // Await the actual worker's return before checking the absence of later sends and writes.
        const { data: launch } = await client.rpc("start_affaire_intake_analysis", { p_project_id: projectId, p_read_scans: true });
        expect(launch?.[0]).toMatchObject({ outcome: "launched", piece_count: 3 });
        const launchId = launch![0].launch_id;
        const worker = expect.poll(async () => {
          const response = await fetch(new URL("/api/internal/workflows/recover", localOrigin),
            { headers: { authorization: `Bearer ${recoverySecret}` } });
          expect(response.status).toBe(200);
          return (await client.from("affaire_intake_uploads").select("attempt_count").eq("id", launchId).single()).data?.attempt_count;
        }, DEV_SERVER_WORK).toBe(1);
        try {
          await expect.poll(reads, DEV_SERVER_WORK).toBe(before + 1);
          await removeOriginal();
          await querySql(`update public.affaire_intake_uploads set processing_lease_expires_at=clock_timestamp()-interval '1 second'
            where id='${launchId}' and attempt_count=1 and status='launch_processing';`);
        } finally {
          await setDecisionsControl({ transcriptionModel: true });
          await worker;
        }
        expect(await reads()).toBe(before + 1);
        expect((await client.from("affaire_briefs").select("id").eq("project_id", projectId)).data).toEqual([]);
        expect((await documents()).map(doc => doc.analysis_completed_at)).toEqual([null, null, null]);
        expect((await client.from("affaire_intake_uploads").select("status,attempt_count,brief_published_revision")
          .eq("id", launchId).single()).data).toEqual({ status: "launch_processing", attempt_count: 1, brief_published_revision: null });
        // Retire this deliberately abandoned fixture before another journey runs its recovery sweep.
        await querySql(`update public.affaire_intake_uploads set processing_lease_expires_at=clock_timestamp()-interval '31 minutes'
          where id='${launchId}'; select public.stop_affaire_intake_analysis('${launchId}',null);`);
        return;
      }
      await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
      if (unavailableAt === "transcription") {
        await expect.poll(reads, DEV_SERVER_WORK).toBe(before + 1);
        await removeOriginal();
        await setDecisionsControl({ transcriptionModel: true });
      }
      const batch = async () => (await client.from("affaire_intake_uploads")
        .select("status,attempt_count,brief_published_revision").eq("project_id", projectId).eq("launch_read_scans", true).single()).data;
      await expect.poll(async () => {
        const row = await batch();
        return row?.attempt_count === 1 && row.status !== "launch_processing" ? row.status : null;
      }, DEV_SERVER_WORK).toBe("partial_failure");
      expect((await batch())?.brief_published_revision).toBeNull();
      expect((await client.from("affaire_briefs").select("id").eq("project_id", projectId)).data).toEqual([]);
      expect((await documents())[1]).toMatchObject({ classification_status: "failed", analysis_completed_at: expect.any(String),
        issues: expect.arrayContaining([expect.stringMatching(/source/i)]) });
      for (const piece of [first, second, third]) await validateIntakeDocument(screen, piece.file_name, "annexes");
      await prepareIntakeBrief(screen);
      await expect.poll(async () => (await client.from("affaire_briefs").select("received_pieces")
        .eq("project_id", projectId).maybeSingle()).data?.received_pieces, DEV_SERVER_WORK).toEqual(expect.arrayContaining([
        expect.stringContaining(first.file_name), expect.stringContaining(third.file_name),
      ]));
      const readings = await client.from("affaire_intake_document_transcriptions").select("document_id,status")
        .in("document_id", [first.id, second.id, third.id]);
      expect(readings.data).toHaveLength(2);
      expect(readings.data).toEqual(expect.arrayContaining([first, third].map(doc => ({ document_id: doc.id, status: "completed" }))));
      expect(await reads()).toBe(before + 2);
      const restored = await client.storage.from("affaire-intake").upload(second.storage_path!,
        await readFile(path.join(directory, second.file_name)), { contentType: "image/png" });
      expect(restored.error).toBeNull();
      const retry = await callServerAction(browser, await serverActionId("retryAffaireDocumentAnalysis", LOCAL_RUNTIME_ACTIONS),
        { projectId, documentIds: [second.id], choice: await fixturePlanChoice() });
      expect(retry).toMatchObject({ status: 200, digest: null });
      await expect.poll(async () => (await client.from("affaire_intake_document_transcriptions").select("status")
        .eq("document_id", second.id).maybeSingle()).data?.status, DEV_SERVER_WORK).toBe("completed");
    } finally {
      await setDecisionsControl({});
      if (fixtureStore) await rm(fixtureStore, { force: true });
      fixtureStore = undefined;
    }
  });
}

// A reading stopped by a failure is read again by « Relancer l’analyse », after its response; a reading already done is
// kept. The assistant then gets the text with the image it reads, labelled as unverified, and cites the piece's page.
// GPT-6.3 Astra is not listed when the piece arrives (the reading stops on MODEL_UNAVAILABLE), then listed for the retry.
test("INTOCR03 a historical Drive reconnection during an individual transcription sends the page only on the caller’s plan", {
  tags: ["critical", "local", "chatgpt", "intake"], session: "army", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  if (liveProbe || !await preparePlanFixture()) throw new Error("Two fictional ChatGPT accounts are required.");
  const { client, userId: depositor } = await localClient();
  const caller = await createLocalChatGptOwner();
  await makeOwnedDirector(depositor, caller.userId);
  await querySql(`update public.tenant_memberships set role='admin' where user_id='${caller.userId}' and is_default`);
  const callerStore = await writePlanFixture(caller.email, null, false);
  let recovery: Promise<Response> | undefined;
  try {
    const profile = JSON.parse(await readFile(callerStore, "utf8"));
    profile.profiles[0].accessToken = "army-chatgpt-fixture-second";
    await writeFile(callerStore, JSON.stringify(profile));
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const name = `ARMY-historical-ocr-${Date.now()}`;
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const { projectId } = await createEstimateViaWizard(ui, { projectName: name, title: name },
      { runPrefix: name, projectName: name, ownedEstimates: [] });
    const lot = randomUUID(), piece = randomUUID();
    const tenant = (await client.from("estimate_projects").select("tenant_id").eq("id", projectId).single()).data!.tenant_id;
    const path = `${tenant}/${projectId}/${lot}/${piece}/photo.png`;
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAW9JTswAAAABJRU5ErkJggg==", "base64");
    const digest = createHash("sha256").update(png).digest("hex");
    const pages = async () => (await readFile(transportLog, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line))
      .filter(row => row.task === "transcription" && row.digest === digest).map(({ page, fixtureProfile }) => ({ page, fixtureProfile }));
    const before = (await pages()).length;
    await querySql(`insert into public.affaire_intake_uploads(id,project_id,created_by,status,completed_at)
      values ('${lot}','${projectId}','${depositor}','failed',clock_timestamp());
      insert into public.affaire_intake_documents(id,upload_id,created_by,file_name,mime_type,storage_path,upload_status,classification_status)
      values ('${piece}','${lot}','${depositor}','photo.png','image/png','${path}','uploaded','failed')`);
    expect((await client.storage.from("affaire-intake").upload(path, png, { contentType: "image/png" })).error).toBeNull();
    const sibling = await historicalDriveLink(projectId, lot, false);
    await setDecisionsControl({ transcriptionModel: true, holdTranscription: true });
    await signInAs({ app, screen, browser }, caller.email);
    await ui.app.open(`/dashboard/affaires/${projectId}?intakeDocument=${piece}#intake`);
    await screen.getByRole("button", "Actions pour photo.png", { exact: true }).click();
    await screen.getByRole("menuitem", "Relancer l'analyse", { exact: true }).click();
    await expect(screen.getByRole("dialog", "Relancer l'analyse", { exact: true })).toHaveCount(0);
    const expected = [{ page: null, fixtureProfile: "second" }];
    await expect.poll(async () => (await pages()).slice(before), DEV_SERVER_WORK).toEqual(expected);
    expect((await sibling.attach()).resumed).toEqual([lot]);
    recovery = fetch(new URL("/api/internal/workflows/recover", localOrigin), { headers: { authorization: `Bearer ${recoverySecret}` } });
    await expect.poll(async () => {
      const state = (await client.from("affaire_intake_uploads").select("status,attempt_count").eq("id", lot).single()).data!;
      return (await pages()).length > before + 1 || (state.attempt_count > 0 && ["failed", "ready", "partial_failure"].includes(state.status));
    }, DEV_SERVER_WORK).toBe(true);
    expect((await pages()).slice(before)).toEqual(expected);
    await setDecisionsControl({ transcriptionModel: true });
    await expect.poll(async () => (await client.from("affaire_intake_document_transcriptions").select("source_sha256,status")
      .eq("document_id", piece).maybeSingle()).data, DEV_SERVER_WORK).toEqual({ source_sha256: digest, status: "completed" });
    await expect.poll(async () => (await client.from("affaire_intake_documents").select("issues").eq("id", piece).single()).data?.issues,
      DEV_SERVER_WORK).not.toContain("Analyse IA en cours.");
    expect((await pages()).slice(before)).toEqual(expected);
  } finally {
    await setDecisionsControl({ transcriptionModel: true });
    await recovery;
    await setDecisionsControl({});
    await rm(callerStore, { force: true });
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

test("INTOCR02 the analysis retry reads a stopped transcription again after its response, and the assistant reads the text", {
  tags: ["critical", "local", "chatgpt", "intake"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  if (liveProbe) throw new Error("INTOCR02 uses only the fictional provider transport fixture.");
  if (!await preparePlanFixture()) throw new Error("INTOCR02 requires its own temporary ChatGPT profile.");
  await setDecisionsControl({});
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const prefix = `ARMY-transcription-retry-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Transcription relancée" }, army);
    const { client } = await localClient();

    // A fictional 1×1 PNG « delivery note »: the fixture's reading of an image is its text.
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
    await mkdir(directory, { recursive: true });
    const imagePath = path.join(directory, "bon-relance-ARMY.png");
    await writeFile(imagePath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAW9JTswAAAABJRU5ErkJggg==", "base64"));
    const sha = createHash("sha256").update(await readFile(imagePath)).digest("hex");
    const readTransport = async () => (await readFile(transportLog, "utf8")).trim().split("\n").filter(Boolean)
      .map((entry) => JSON.parse(entry) as Record<string, unknown>).filter((entry) => !isAbsorbedClientAbort(entry));
    const readings = async () => (await readTransport()).filter((entry) => entry.task === "transcription").length;

    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
    await browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first().setInputFiles(imagePath);
    await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
    const piece = async () => {
      const result = await client.from("affaire_intake_documents").select("id,analysis_launch_id,classification_status").eq("project_id", ids.projectId);
      if (result.error) throw new Error(`Owned intake read failed: ${result.error.code}`);
      expect(result.data).toHaveLength(1);
      return result.data[0]!;
    };
    const transcription = async () => {
      const result = await client.from("affaire_intake_document_transcriptions")
        .select("status,pages,pages_needed,model,error_code,source_sha256,updated_at").eq("document_id", (await piece()).id).maybeSingle();
      if (result.error) throw new Error(`Owned transcription read failed: ${result.error.code}`);
      return result.data;
    };
    const lotStatus = async () => {
      const result = await client.from("affaire_intake_uploads").select("status").eq("id", (await piece()).analysis_launch_id!).single();
      if (result.error) throw new Error(`Owned intake lot read failed: ${result.error.code}`);
      return result.data.status;
    };
    // At launch the plan does not list GPT-6.3 Astra: the reading stops, recorded on its row, and the lot ends.
    await expect.poll(async () => (await transcription())?.status ?? null, { timeout: 120_000 }).toBe("failed");
    expect(await transcription()).toMatchObject({ status: "failed", pages: [], error_code: "MODEL_UNAVAILABLE", source_sha256: sha });
    await expect.poll(lotStatus, { timeout: 60_000 }).toMatch(/^(ready|partial_failure)$/);
    const { id: documentId } = await piece();
    const readingsAtArrival = await readings();

    // GPT-6.3 Astra is listed, but its answer is held: the analysis answers first, then the reading follows it.
    await setDecisionsControl({ transcriptionModel: true, holdTranscription: true });
    // The dossier's document desk, where each piece's analysis is retried.
    const desk = `/dashboard/affaires/${ids.projectId}?intakeDocument=${documentId}#intake`;
    await ui.app.open(desk);
    const rowActions = screen.getByRole("button", "Actions pour bon-relance-ARMY.png", { exact: true });
    const retry = screen.getByRole("menuitem", "Relancer l'analyse", { exact: true });
    await expect(rowActions).toBeEnabled(DEV_SERVER_WORK);
    await rowActions.click();
    await retry.click();
    await expect(screen.getByRole("dialog", "Relancer l'analyse", { exact: true })).toHaveCount(0);
    await expect(screen.getByText(/1 pièce analysée\./)).toBeVisible(DEV_SERVER_WORK);
    await expect.poll(readings, DEV_SERVER_WORK).toBe(readingsAtArrival + 1);
    expect(await transcription()).toMatchObject({ status: "failed", error_code: "MODEL_UNAVAILABLE" });
    // The open preview says a reading runs, then shows its text when it ends, without reopening the piece.
    const preview = screen.getByRole("complementary", "Aperçu de la pièce sélectionnée", { exact: true });
    await expect(preview.getByTestId("document-transcription-pending")).toBeVisible(DEV_SERVER_WORK);
    await setDecisionsControl({ transcriptionModel: true });
    await expect.poll(async () => (await transcription())?.status ?? null, DEV_SERVER_WORK).toBe("completed");
    const shown = preview.getByTestId("document-transcription");
    await expect(shown).toHaveAttribute("data-status", "completed", DEV_SERVER_WORK);
    await shown.getByText("Transcription automatique", { exact: true }).click();
    await expect(shown.getByText(/Tube cuivre DN20 \| 12 m/)).toBeVisible();
    const read = await transcription();
    expect(read).toMatchObject({ status: "completed", error_code: null, model: "gpt-6.3-astra", source_sha256: sha, pages_needed: 1,
      pages: [{ page: 1, text: "BON DE LIVRAISON ARMY\nTube cuivre DN20 | 12 m\nRéf. [illisible]", illegible: 1 }] });
    const sent = (await readTransport()).filter((entry) => entry.task === "transcription").slice(readingsAtArrival);
    expect(sent.map(({ inputKind, model, reasoningEffort }) => ({ inputKind, model, reasoningEffort })))
      .toEqual([{ inputKind: "image", model: "gpt-6.3-astra", reasoningEffort: "high" }]);
    const events = await client.from("affaire_intake_events").select("id").eq("document_id", documentId).eq("reason", "Analyse relancée manuellement.");
    expect(events.error).toBeNull();
    expect(events.data).toHaveLength(1);

    // A second retry keeps the completed reading of the same content: nothing more reaches the plan for it.
    await ui.app.open(desk);
    await expect(rowActions).toBeEnabled(DEV_SERVER_WORK);
    await rowActions.click();
    await retry.click();
    await expect(screen.getByRole("dialog", "Relancer l'analyse", { exact: true })).toHaveCount(0);
    await expect(screen.getByText(/1 pièce analysée\./)).toBeVisible(DEV_SERVER_WORK);

    // The assistant reads the image with its stored text, and cites the piece's page.
    const assistantBefore = (await readTransport()).filter((entry) => entry.task === "assistant").length;
    await ui.app.open(`/dashboard/estimates/${ids.versionId}/edit`);
    const question = "INTOCR02 Que mentionne le bon de livraison ?";
    const panel = await openProjectAssistant(screen);
    await panel.getByTestId("assistant-input").fill(question);
    await panel.getByTestId("assistant-send").click();
    const answer = panel.getByTestId("assistant-message-assistant");
    await expect(answer).toHaveAttribute("data-status", "complete", DEV_SERVER_WORK);
    await expect(answer).toContainText("Le bon de livraison mentionne 12 m de tube cuivre DN20 bon-relance-ARMY.png, p. 1, d’après sa transcription automatique non vérifiée.");
    const citation = answer.getByTestId("assistant-document-link");
    await expect(citation).toHaveCount(1);
    await expect(citation).toHaveText("bon-relance-ARMY.png, p. 1");
    await expect(citation).toHaveAttribute("href", `/api/affaires/${ids.projectId}/intake/files/${documentId}/preview#page=1`);
    const screenshot = await app.screenshot("assistant-transcription-answer");
    const asked = (await readTransport()).filter((entry) => entry.task === "assistant").slice(assistantBefore);
    expect(asked.map(({ step, transcriptionSent }) => ({ step, transcriptionSent }))).toEqual([
      { step: 0, transcriptionSent: false }, { step: 1, transcriptionSent: false }, { step: 2, transcriptionSent: true },
    ]);
    // The reading of the second retry never came: the stored one is the same row, unchanged.
    expect(await readings()).toBe(readingsAtArrival + 1);
    expect((await transcription())?.updated_at).toBe(read!.updated_at);
    expect((await readTransport()).filter((entry) => entry.provider === "forbidden")).toEqual([]);

    await recordEvidence(army, "intake-transcription-retry", { ids, documentId, arrivalError: "MODEL_UNAVAILABLE", retryReadings: sent.length,
      secondRetryReadings: 0, assistantTranscriptionSent: true, citedPage: 1, provider: "chatgpt-fixture", screenshot,
      boundary: "Owned ephemeral backend, fictional PNG, simulated ChatGPT transport; no client document or live inference." });
  } finally {
    await setDecisionsControl({});
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

test("INTWORD01 Word analysis reports per-file failures and preserves manual choice until a proposal is applied", {
  tags: ["critical", "local", "chatgpt", "intake"], session: "army", trace: "off", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  if (liveProbe) throw new Error("INTWORD01 requires the fictional provider transport fixture.");
  if (!await preparePlanFixture()) throw new Error("INTWORD01 requires its own temporary profile.");
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const prefix = `ARMY-word-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Word et propositions" }, army);
    const { client } = await localClient();
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
    await mkdir(directory, { recursive: true });
    const files = [
      { name: "01-corrompu.docx", bytes: Buffer.from([1, 2, 3]) },
      { name: "02-note.doc", bytes: await readFile("e2e/fixtures/word/intake-word.doc") },
      { name: "03-note.docx", bytes: await readFile("e2e/fixtures/word/intake-word.docx") },
      { name: "04-plan.pdf", bytes: await readFile("e2e/fixtures/sample-plan.pdf") },
    ];
    for (const file of files) await writeFile(path.join(directory, file.name), file.bytes);
    const documents = async () => {
      const result = await client.from("affaire_intake_documents")
        .select("id,file_name,classification_status,classification_source,document_kind,extracted_metadata,manually_overridden_at")
        .eq("project_id", ids.projectId).order("created_at");
      if (result.error) throw new Error(`Owned Word read failed: ${result.error.code}`);
      return result.data;
    };
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
    await browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first()
      .setInputFiles(files.map(file => path.join(directory, file.name)));
    await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
    await expect.poll(async () => {
      const rows = await documents();
      return rows.length === 4 && rows.every(row => !["awaiting_launch", "queued", "processing"].includes(row.classification_status));
    }, { timeout: 60_000 }).toBe(true);
    for (const row of await documents()) {
      const category = row.file_name.endsWith(".pdf") ? "annexes" : "emails";
      await ui.app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${row.id}#intake`);
      await screen.getByRole("button", `Détails de ${row.file_name}`, { exact: true }).click();
      const details = screen.getByRole("dialog", "Document et détails", { exact: true });
      await details.getByRole("button", "Reclasser", { exact: true }).click();
      await details.getByLabel("Nouvelle catégorie", { exact: true }).selectOption({ value: category });
      await details.getByRole("button", "Valider", { exact: true }).click();
      await expect.poll(async () => (await documents()).find(doc => doc.id === row.id)).toMatchObject({ document_kind: category, classification_source: "manual" });
      // As in INTRETRY01: the server's work first, with its budget, then the button it gives back.
      await expect(details).toHaveAttribute("aria-busy", "false", DEV_SERVER_WORK);
      await expect(details.getByRole("button", "Reclasser", { exact: true })).toBeVisible();
      await details.getByRole("button", "Fermer", { exact: true }).click();
      await expect(details).not.toBeVisible();
    }
    await screen.getByRole("checkbox", "Sélectionner les documents de cette page", { exact: true }).check();
    await screen.getByRole("button", "Réanalyser (4)", { exact: true }).click();
    await expect(screen.getByRole("dialog", "Relancer l'analyse", { exact: true })).toHaveCount(0);
    await expect(screen.getByText(/3 pièces analysées. 1 pièce non analysée./)).toBeVisible(DEV_SERVER_WORK);
    await expect(screen.getByText("01-corrompu.docx : Le fichier Word est invalide ou corrompu. Réenregistrez-le en DOCX ou exportez-le en PDF.", { exact: true })).toBeVisible();
    await expect(screen.getByText(/sélection restante/)).toHaveCount(0);
    const rows = await documents();
    expect(rows.filter(row => row.classification_source === "manual")).toHaveLength(4);
    for (const word of rows.filter(row => row.file_name.startsWith("02-") || row.file_name.startsWith("03-"))) {
      expect(word).toMatchObject({ document_kind: "emails", extracted_metadata: { clientName: "Client réanalyse fictif", aiCategoryProposal: { category: "cctp" } } });
    }
    const pdf = rows.find(row => row.file_name === "04-plan.pdf")!;
    expect(pdf.document_kind).toBe("annexes");
    await screen.getByRole("button", "Voir la proposition IA pour 04-plan.pdf", { exact: true }).click();
    const details = screen.getByRole("dialog", "Document et détails", { exact: true });
    const proposal = details.getByRole("region", "Proposition de catégorie IA", { exact: true });
    await expect(proposal.getByText("Proposition IA : Plans", { exact: true })).toBeVisible();
    await expect(proposal.getByText("Vue isométrique", { exact: true })).toBeVisible();
    await details.getByRole("button", "Fermer", { exact: true }).click();
    expect((await documents()).find(row => row.id === pdf.id)?.document_kind).toBe("annexes");
    await screen.getByRole("button", "Voir la proposition IA pour 04-plan.pdf", { exact: true }).click();
    await proposal.getByRole("button", "Appliquer la catégorie proposée", { exact: true }).click();
    await expect.poll(async () => (await documents()).find(row => row.id === pdf.id)).toMatchObject({ document_kind: "plans", classification_source: "manual" });
    await recordEvidence(army, "word-analysis-proposal", { supportedFormats: ["doc", "docx"], invalidFirstFileDidNotStopOthers: true,
      successful: 3, failed: "01-corrompu.docx", manualChoicePreservedBeforeAcceptance: true, categoryAfterExplicitAcceptance: "plans",
      boundary: "Fictional documents, isolated DB/Storage and simulated provider transport; no private file or live inference." });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

test("INTPPTX01 a presentation at creation and a second in the dossier wait for an explicit reading", {
  tags: ["critical", "local", "chatgpt", "intake"], session: "army", trace: "off", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  if (liveProbe || !await preparePlanFixture()) throw new Error("INTPPTX01 requires an isolated fictional provider.");
  const prefix = `ARMY-pptx-${randomUUID()}`;
  const directory = path.resolve(".build/intake-fixtures", prefix);
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const { client } = await localClient();
    const original = "e2e/fixtures/phasage-fictif.pptx";
    const bytes = await readFile(original);
    await ui.app.open("/dashboard/affaires/new");
    await browser.locator("#details-project-name").fill(prefix);
    await browser.locator('input[aria-label="Pièces à déposer"]').setInputFiles(original);
    await screen.getByRole("button", "Créer et déposer les pièces", { exact: true }).click();
    await expect.poll(async () => new URL(await browser.url()).searchParams.get("view"), DEV_SERVER_WORK).toBe("dossier");
    const projectId = new URL(await browser.url()).pathname.split("/").at(-1)!;
    const documents = async () => {
      const result = await client.from("affaire_intake_documents").select("id,file_name,storage_path,upload_status,classification_status,extracted_metadata")
        .eq("project_id", projectId).order("created_at");
      if (result.error) throw new Error(result.error.code);
      return result.data;
    };
    const [first] = await documents();
    expect(first).toMatchObject({ file_name: "phasage-fictif.pptx", classification_status: "awaiting_launch" });
    const copy = await client.storage.from("affaire-intake").download(first.storage_path!);
    expect(copy.error).toBeNull();
    expect(Buffer.from(await copy.data!.arrayBuffer()).equals(bytes)).toBe(true);

    const { unzipSync, zipSync, strFromU8, strToU8 } = await import("fflate");
    const entries = unzipSync(bytes);
    const part = "ppt/slides/slide2.xml";
    entries[part] = strToU8(strFromU8(entries[part]).replace("12 juin", "17 juin"));
    const next = path.join(directory, "Calendrier.pptx");
    await mkdir(directory, { recursive: true });
    await writeFile(next, zipSync(entries));
    await screen.getByRole("button", "Ajouter des pièces", { exact: true }).click(DEV_SERVER_WORK);
    await screen.getByRole("dialog", "Ajouter des documents", { exact: true })
      .getByLabel("Ajouter des pièces à l'affaire", { exact: true }).setInputFiles(next);
    await expect.poll(async () => (await documents()).filter(row => row.upload_status === "uploaded").length, DEV_SERVER_WORK).toBe(2);
    const pending = await documents();
    expect(pending.map(row => row.classification_status)).toEqual(["awaiting_launch", "awaiting_launch"]);
    for (const row of pending) expect(row.extracted_metadata).not.toHaveProperty("presentation");
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    await screen.getByRole("button", "Classer les pièces", { exact: true }).click(DEV_SERVER_WORK);
    await expect.poll(async () => (await documents()).filter(row => row.classification_status === "classified").length, DEV_SERVER_WORK).toBe(2);
    await waitForIntakeLaunchToClose(client, projectId);
    const [initial, updated] = await documents();
    expect(initial.extracted_metadata).toMatchObject({ presentation: { count: 2 } });
    expect(JSON.stringify(updated.extracted_metadata)).toContain("Pose | Zone Est | 17 juin");
    await ui.app.open(`/dashboard/affaires/${projectId}?intakeDocument=${updated.id}#intake`);
    const preview = screen.getByRole("complementary", "Aperçu de la pièce sélectionnée", { exact: true });
    await expect(preview.getByRole("heading", "Diapositive 2 sur 2", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await recordEvidence({ runPrefix: prefix, projectName: prefix, ownedEstimates: [] }, "powerpoint-reading", {
      projectId, preservedOriginal: true, explicitLaunch: true, fictionalTransport: true,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});
