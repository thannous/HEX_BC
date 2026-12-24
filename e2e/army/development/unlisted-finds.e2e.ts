import { createHash, randomUUID } from "node:crypto";
import { expect } from "e2e";
import type { ItemSelectionResponse } from "../../../src/lib/takeoff/item-table-contracts";
import { AFFAIRE_INTAKE_BUCKET } from "../../../src/lib/affaires/intake";
import { apiRequest, armyTest, recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { compileDevelopmentPageReads, compileDevelopmentRoutes } from "./development-compiles";
import { querySql } from "../local/calculation-gate-support";
import { activateOwnedPlanDispatch, deactivateOwnedPlanDispatch, fictionalPlanPdf, readOwnedPlanJobs, runOwnedPlanDispatch,
  runOwnedTakeoffCommand, seedPlanDossier } from "../takeoff/plan-dispatch-support";
import { acceptOwnedTemplate, activateOwnedItemListOrder, deactivateOwnedItemListOrder, publishOwnedItemTemplate } from "../takeoff/poste-reading-support";
import { ownedWorkerHostId, signUpWorkerOwner } from "../takeoff/worker-support";

armyTest("TKFIND01 les ouvrages hors liste sont décidés, mesurés sur le forfait du membre et reconnus à la relecture",
  { session: "army", trace: "off", tags: ["critical","development","takeoff-worker","local"], timeout: 300000 }, async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    await ui.app.open("/dashboard/affaires");
    const owner = await signUpWorkerOwner(ui,"TF1");
    await activateOwnedPlanDispatch();
    await activateOwnedItemListOrder();
    try {
      const dossier = await seedPlanDossier(ui,owner,[{ name: "ventilation.pdf", pages: 2 }]);
      const project = dossier.projectId;
      const profile = await dossier.setup.from("profiles").update({ full_name: "Camille Exemple" }).eq("id",owner.userId);
      expect(profile.error).toBeNull();
      const [plan] = dossier.plans;
      await publishOwnedItemTemplate(dossier.setup,owner,["Lavabo","Vanne","Robinet"].map((label,i) =>
        ({ id: `poste-${i}`, label, expectedUnit: "u" })));
      await acceptOwnedTemplate(ui.browser, project);
      const launch = await runOwnedTakeoffCommand(owner,["launch",project,dossier.planSetId,randomUUID(),"1",plan.id]);
      expect(launch.result?.outcome).toBe("admitted");
      const [initial] = await readOwnedPlanJobs(project);
      const finds = ["Grille à ailettes","Diffuseur carré","Trappe de visite"].map((designation,i) =>
        ({ designation, page: 2, evidence: `Repère fictif V${i + 1}` }));
      await runOwnedPlanDispatch(ui,owner,project,{ itemAnswers: { [initial.id]: { finds, findsTruncated: true,
        items: { Lavabo: { quantity: 1, unit: "u", page: 1 } } } } });
      const itemsPath = `/api/affaires/${project}/takeoff/items`;
      // Finish the cold Next.js compiles before the page starts these reads in parallel (#707).
      await compileDevelopmentPageReads(ui.browser, "affaire-takeoff");
      const address = `/dashboard/affaires/${project}/takeoff?postes=liste`;
      const open = async () => { await ui.app.open(address); await waitForHydration(ui.browser); };
      await open();
      const block = ui.browser.locator("#ouvrages-hors-liste");
      const row = (name: string) => ui.browser.locator("#ouvrages-hors-liste li").filter({ hasText: name });
      const button = (name: string) => ui.screen.getByRole("button",name,{ exact: true });
      for (const width of [1440,390]) {
        await ui.browser.setViewport({ width,height: 844 });
        await expect(block).toContainText("Ouvrages vus sur le plan, hors liste (3)");
        await expect(row(finds[0].designation)).toContainText("Repère fictif V1");
        // The affaire has one plan: each find says its page, not the plan's name again.
        await expect(row(finds[0].designation)).toContainText("page 2");
        await expect(row(finds[0].designation)).not.toContainText("ventilation.pdf");
        await expect(block).toContainText("ventilation.pdf · liste incomplète : la lecture a vu d’autres ouvrages.");
        await expect(ui.screen.getByText(/2 postes sur 3 non trouvés et 3 ouvrages vus hors liste/)).toBeVisible();
        await expect(ui.screen.getByText(/Aucun DPGF dans le dossier : liste issue du gabarit Plomberie, version 2 \(3 postes\)/)).toHaveCount(2);
      }
      const attestedPage = `/api/takeoff/jobs/${initial.id}/vector-plans/${plan.id}#page=2`;
      await expect(row(finds[0].designation).getByRole("link", /Voir le plan/)).toHaveAttribute("href", attestedPage);
      await row(finds[2].designation).getByRole("button",`Actions pour ${finds[2].designation}`,{ exact: true }).click();
      await ui.screen.getByRole("menuitem","Écarter",{ exact: true }).click();
      await ui.screen.getByLabel("Motif",{ exact: true }).selectOption({ value: "other" });
      await ui.screen.getByLabel("Précisez le motif").fill("Lot entretien fictif");
      await button("Confirmer la mise à l’écart").click();
      await expect(block).toContainText("Écartés 1");
      const ownerCookies = await ui.browser.cookies();
      const reader = await signUpWorkerOwner(ui,"TF2");
      await querySql(`update public.tenant_memberships set is_default=false where user_id='${reader.userId}';
        insert into public.tenant_memberships(tenant_id,user_id,role,is_default) values ('${owner.tenantId}','${reader.userId}','director',true);`);
      await open();
      await block.getByRole("button","Écartés 1",{ exact: true }).click();
      await expect(block).toContainText("Lot entretien fictif");
      await expect(block).toContainText("Camille Exemple");
      const directorProof = row(finds[0].designation).getByRole("link", /Voir le plan/);
      await expect(directorProof).toHaveAttribute("href", attestedPage);
      const readPdf = (url: string) => ui.browser.evaluate(async url => {
        const response = await fetch(url);
        const digest = await crypto.subtle.digest("SHA-256", await response.arrayBuffer());
        return { status: response.status, hash: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("") };
      }, url);
      const pdf = await readPdf((await directorProof.getAttribute("href"))!);
      expect(pdf).toEqual({ status: 200, hash: plan.hash });
      await expect(block.getByRole("button","Ajouter à la liste",{ exact: true })).toHaveCount(0);
      await expect(block.getByRole("button","Annuler la mise à l’écart",{ exact: true })).toHaveCount(0);
      expect((await apiRequest(ui.browser,"POST",`/api/affaires/${project}/takeoff/items/finds`,{ kind: "dismiss",
        intentKey: randomUUID(),jobId: initial.id,index: 0,reason: "outside_scope" })).status).toBe(403);
      const directorCookies = await ui.browser.cookies();
      await ui.browser.setCookies(ownerCookies);
      await open();
      for (const f of finds.slice(0,2)) await row(f.designation).getByRole("checkbox").check();
      await button("Ajouter les 2 ouvrages à la liste").click();
      const dialog = ui.screen.getByRole("dialog","Ajouter à la liste",{ exact: true });
      for (const f of finds.slice(0,2)) {
        const fields = dialog.getByRole("group",f.designation,{ exact: true });
        await fields.getByLabel("Unité").fill("u");
        await fields.getByLabel("Section",{ exact: true }).selectOption({ value: "new" });
        await fields.getByLabel("Nom de la nouvelle section").fill("Ventilation");
      }
      await button("Confirmer l’ajout").click();
      await expect.poll(async () => (await dossier.setup.from("takeoff_find_decisions").select("item_id")
        .eq("project_id",project).not("item_id","is",null)).data?.length).toBe(2);
      await expect(ui.screen.getByText("5 postes · révision 2", { exact: false })).toBeVisible();
      await ui.screen.getByText("Ajouter un poste", { exact: true }).click();
      const manual = ui.screen.getByRole("form", "Ajouter un poste", { exact: true });
      await manual.getByRole("textbox", "Désignation", { exact: true }).fill("Poste manuel témoin");
      await manual.getByLabel("Section", { exact: true }).selectOption({ label: "Ventilation" });
      await manual.getByRole("button", "Ajouter le poste", { exact: true }).click();
      await expect(ui.screen.getByText("6 postes · révision 3", { exact: false })).toBeVisible();
      expect(await readOwnedPlanJobs(project)).toHaveLength(1);
      // Check the actual selection before the preview. Newly added items may have no reading on the plan yet.
      const openRemeasure = async (click: () => Promise<unknown>, count: number) => {
        await compileDevelopmentRoutes(ui.browser,
          [`${itemsPath}/selection`, `${itemsPath}/remeasure/preview`], "the selection and remeasure preview");
        const [response] = await Promise.all([ui.browser.waitForResponse(`**${itemsPath}/selection`), click()]);
        expect(response.status).toBe(200);
        const { data } = await response.json<{ data: ItemSelectionResponse }>();
        expect(data.count).toBe(data.items.length);
        const ids = [...data.items.map(item => item.itemId), ...data.missing];
        expect(ids).toHaveLength(count);
        expect(new Set(ids).size).toBe(count);
        return ids.sort();
      };
      const selected = await openRemeasure(() => button("Mesurer les postes ajoutés sur ventilation.pdf (2)").click(), 2);
      await expect(ui.screen.getByTestId("poste-remeasure-reading")).toContainText("Lecture de 2 postes sur 1 plan");
      const initialDecisions = await dossier.setup.from("takeoff_find_decisions").select("item_id")
        .eq("project_id", project).eq("job_id", initial.id).not("item_id", "is", null);
      expect(initialDecisions.error).toBeNull();
      expect(initialDecisions.data?.map(decision => decision.item_id).sort()).toEqual(selected);
      await compileDevelopmentRoutes(ui.browser, [`${itemsPath}/remeasure`], "the remeasure confirmation");
      // Reserve the owned host until its browser-triggered dispatcher yields. The fixture dispatcher then supplies
      // the controlled answers, through the real ledger, worker and publication.
      const host = await ownedWorkerHostId();
      const holder = randomUUID();
      await querySql(`update private.takeoff_host_slots set job_id='${initial.id}',holder_token='${holder}',acquired_at=now(),
        expires_at=now()+interval '3 minutes' where host_id='${host}' and holder_token is null;`);
      await button("Confirmer la demande sur mon forfait").click();
      await expect(ui.screen.getByTestId("poste-remeasure-preview")).toHaveCount(0);
      const measured = (await readOwnedPlanJobs(project)).find(j => j.id !== initial.id)!;
      const request = await dossier.setup.from("takeoff_launch_requests").select("payer_id,manifest").eq("id",measured.launch_request_id).single();
      expect(request.data?.payer_id).toBe(owner.userId);
      expect(request.data?.manifest.order.list.asked_item_ids).toHaveLength(2);
      expect([...(request.data?.manifest.order.list.asked_item_ids ?? [])].sort()).toEqual(selected);
      await querySql(`update private.takeoff_host_slots set job_id=null, holder_token=null, acquired_at=null, expires_at=null
        where host_id='${host}' and holder_token='${holder}';`);
      await runOwnedPlanDispatch(ui,owner,project,{ fromDevelopmentScreen: true, itemAnswers: { [measured.id]: { items: {
        [finds[0].designation]: { quantity: 4,unit: "u",page: 2 }, [finds[1].designation]: { quantity: 6,unit: "u",page: 2 },
      } } } });
      await open();
      const item = ui.browser.locator('table[aria-label="Postes du métré"] tr').filter({ hasText: finds[0].designation });
      await expect(item).toContainText("4 u");
      await item.getByText("Vu sur le plan",{ exact: true }).click();
      await expect(item).toContainText("Repère fictif V1");
      const reread = await runOwnedTakeoffCommand(owner,["launch",project,dossier.planSetId,randomUUID(),"1","-",initial.id]);
      expect(reread.result?.outcome).toBe("admitted");
      const next = (await readOwnedPlanJobs(project)).find(j => j.launch_request_id === reread.result?.requestId)!;
      const changed = finds.map(f => ({ ...f, designation: f.designation.toUpperCase().normalize("NFD").replace(/\p{M}/gu,"").replaceAll(" ","  ") }));
      const splitFind = "Évacuation EV en PVC Me DN 125 et DN 140";
      await runOwnedPlanDispatch(ui,owner,project,{ itemAnswers: { [next.id]: { finds: [...changed,
        { designation: splitFind, evidence: "Repère fictif V4", page: 1 }] } } });
      await open();
      await expect(block).toContainText("Ouvrages vus sur le plan, hors liste (1)");
      await expect(block).toContainText(splitFind);
      await block.getByRole("button","Écartés 1",{ exact: true }).click();
      await button("Annuler la mise à l’écart").click();
      await expect(block).toContainText("Ouvrages vus sur le plan, hors liste (2)");
      await expect(block).toContainText(changed[2].designation);

      await ui.browser.setViewport({ width: 1440, height: 844 });
      await compileDevelopmentPageReads(ui.browser, "affaire-takeoff-review");
      await ui.app.open(`/dashboard/affaires/${project}/takeoff/${next.id}/review`);
      // The streamed review redirects to the poste. Wait for the destination and its button before checking
      // hydration, otherwise the check can finish on the redirect and the click can land on the server HTML.
      await expect(ui.browser).toHaveURL(new RegExp(`/dashboard/affaires/${project}/takeoff[?](?:[^#]*&)?posteAnalyse=${next.id}(?:&|$)`));
      await ui.browser.evaluate(() => { performance.setResourceTimingBufferSize(2000); return true; });
      const findingsButton = button("Autres ouvrages repérés");
      await expect(findingsButton).toBeVisible();
      await waitForHydration(ui.browser);
      await findingsButton.click();
      await expect(findingsButton).toHaveAttribute("aria-expanded", "true");
      const workshopFinds = ui.screen.getByRole("tabpanel", "Autres ouvrages repérés", { exact: true });
      // The detail and the PDF may finish in either order. Include their first reads before
      // saving a template and adding the finds. Neither action changes the item shown in this review.
      const reviewReads = () => ui.browser.evaluate(({ itemPath, pdfPath }) => {
        const paths = performance.getEntriesByType("resource").map((entry) => new URL(entry.name).pathname);
        const shown = paths.find((path) => path.startsWith(itemPath + "/") && /^[/][0-9a-f-]{36}$/u.test(path.slice(itemPath.length)));
        return {
          item: paths.filter((path) => path === shown).length,
          pdf: paths.filter((path) => path === pdfPath).length,
        };
      }, { itemPath: itemsPath, pdfPath: `/api/takeoff/jobs/${next.id}/vector-plans/${plan.id}` });
      await expect.poll(reviewReads).toEqual({ item: 1, pdf: 1 });
      const findRow = (name: string) => workshopFinds.getByRole("listitem").filter({ hasText: name });
      // Two finds of this reading are left to sort: each one judged, none ticked for all at once.
      await expect(workshopFinds.getByRole("checkbox")).toHaveCount(2);
      await expect(workshopFinds.getByRole("checkbox", "Tout sélectionner", { exact: true })).toHaveCount(0);
      await expect(findRow(splitFind)).toContainText("Repère fictif V4");
      await workshopFinds.getByRole("checkbox", /Évacuation EV en PVC Me/).check();
      await workshopFinds.getByRole("checkbox", /TRAPPE/).check();
      await workshopFinds.getByRole("button", "Ajouter au métré (2)", { exact: true }).click();
      await findRow(changed[2].designation).getByRole("group", "Unité", { exact: true }).getByRole("button", "u", { exact: true }).click();
      const split = findRow(splitFind);
      await expect(split).toContainText("Proposé : un poste par diamètre (DN 125, DN 140)");
      for (const [offset, diameter] of [125, 140].entries()) {
        const article = split.getByRole("group", `Poste ${offset + 1}`, { exact: true });
        await expect(article.getByLabel("Désignation", { exact: true })).toHaveValue(`Évacuation EV en PVC Me – DN ${diameter}`);
        await expect(article.getByRole("group", "Unité", { exact: true }).getByRole("button", "m", { exact: true }))
          .toHaveAttribute("aria-pressed", "true");
      }
      await split.getByRole("button", "Enregistrer en gabarit personnel", { exact: true }).click();
      await split.getByLabel("Nom du gabarit", { exact: true }).fill("Articles du plan témoin");
      await split.getByRole("button", "Enregistrer le gabarit", { exact: true }).click();
      // Check the owner's committed lines separately from the server action's rendering of the receipt.
      await expect.poll(async () => {
        const rows = await querySql(`select definition #> '{families,0,lines}' from public.takeoff_personal_item_templates
          where tenant_id = '${owner.tenantId}' and owner_id = '${owner.userId}' and definition->>'title' = 'Articles du plan témoin';`);
        return rows.map(line => JSON.parse(line));
      }).toEqual([[125, 140].map(diameter => expect.objectContaining({
        label: `Évacuation EV en PVC Me – DN ${diameter}`, expectedUnit: "m",
      }))]);
      await expect(split.getByText(/2 articles enregistrés dans « Articles du plan témoin »/)).toBeVisible();
      await workshopFinds.getByRole("button", "Ajouter 3 postes au métré", { exact: true }).click();
      // Added, not measured: nothing is read until the estimator confirms the targeted reading and its price.
      await expect(workshopFinds.getByText(/Les 2 ouvrages de .* sont triés/)).toBeVisible();
      await expect(findRow(splitFind)).toContainText("à mesurer");
      expect(await readOwnedPlanJobs(project)).toHaveLength(3);
      const workshopSelection = await openRemeasure(() =>
        workshopFinds.getByRole("button", "Mesurer les 3 postes", { exact: true }).click(), 3);
      await expect(ui.screen.getByTestId("poste-remeasure-reading")).toContainText("Lecture de 3 postes sur 1 plan");
      expect(await reviewReads()).toEqual({ item: 1, pdf: 1 });
      const workshopDecisions = await dossier.setup.from("takeoff_find_decisions").select("item_id,designation,evidence").eq("job_id", next.id);
      expect(workshopDecisions.error).toBeNull();
      expect(workshopDecisions.data?.filter(decision => decision.item_id)).toHaveLength(3);
      expect(workshopDecisions.data?.flatMap(decision => decision.item_id ? [decision.item_id] : []).sort()).toEqual(workshopSelection);
      expect(workshopDecisions.data?.filter(decision => decision.item_id && decision.designation === splitFind)
        .map(decision => decision.evidence)).toEqual(["Repère fictif V4", "Repère fictif V4"]);
      expect(await readOwnedPlanJobs(project)).toHaveLength(3);
      await button("Annuler").click();

      const pieceDossier = await seedPlanDossier(ui, owner, [{ name: "piece-du-dossier.pdf", pages: 2, dossierPiece: true }]);
      const [piecePlan] = pieceDossier.plans;
      const piece = piecePlan.piece!;
      const pieceProject = pieceDossier.projectId;
      await acceptOwnedTemplate(ui.browser, pieceProject);
      const pieceLaunch = await runOwnedTakeoffCommand(owner, ["launch", pieceProject, pieceDossier.planSetId, randomUUID(), "1", piecePlan.id]);
      expect(pieceLaunch.result?.outcome).toBe("admitted");
      const [pieceJob] = await readOwnedPlanJobs(pieceProject);
      await runOwnedPlanDispatch(ui, owner, pieceProject, { itemAnswers: { [pieceJob.id]: { finds: [finds[2]] } } });
      const pieceAddress = `/dashboard/affaires/${pieceProject}/takeoff?postes=liste`;
      await ui.app.open(pieceAddress);
      await row(finds[2].designation).getByRole("button", `Actions pour ${finds[2].designation}`, { exact: true }).click();
      await ui.screen.getByRole("menuitem", "Écarter", { exact: true }).click();
      await ui.screen.getByLabel("Motif", { exact: true }).selectOption({ value: "outside_scope" });
      await button("Confirmer la mise à l’écart").click();
      await expect(block).toContainText("Écartés 1");
      const deletion = await pieceDossier.setup.from("takeoff_jobs").delete().eq("id", pieceJob.id).select("id").single();
      expect(deletion.error).toBeNull();
      expect(deletion.data).toEqual({ id: pieceJob.id });

      await ui.browser.setCookies(directorCookies);
      await ui.app.open(pieceAddress);
      await block.getByRole("button", "Écartés 1", { exact: true }).click();
      await expect(row(finds[2].designation)).toContainText("Hors de mon lot");
      const survivingProof = row(finds[2].designation).getByRole("link", /Voir le plan/);
      await expect(survivingProof).toHaveAttribute("href", /#page=2$/);
      const retainedHref = (await survivingProof.getAttribute("href"))!;
      const currentPieceHref = `/api/affaires/${pieceProject}/intake/files/${piece.id}/preview`;
      expect(await readPdf(currentPieceHref)).toEqual({ status: 200, hash: piecePlan.hash });
      expect(await readPdf(retainedHref)).toEqual({ status: 200, hash: piecePlan.hash });
      // The piece's proof is read and checked each time: the browser keeps nothing, and a tag naming the recorded digest
      // gets the checked bytes, never a 304.
      const readProofHeaders = (url: string, tag: string) => ui.browser.evaluate(async ({ url, tag }) => {
        const response = await fetch(url, { cache: "no-store", headers: { "If-None-Match": tag } });
        return { status: response.status, cache: response.headers.get("cache-control"), etag: response.headers.get("etag") };
      }, { url, tag });
      expect(await readProofHeaders(retainedHref, `"${piecePlan.hash}"`)).toEqual({ status: 200, cache: "private, no-store", etag: null });
      const replacement = await fictionalPlanPdf("Pièce du dossier modifiée", 2);
      const replacementHash = createHash("sha256").update(replacement).digest("hex");
      expect(replacementHash).not.toBe(piecePlan.hash);
      const updated = await pieceDossier.setup.storage.from(AFFAIRE_INTAKE_BUCKET)
        .update(piece.path, replacement, { contentType: "application/pdf" });
      expect(updated.error).toBeNull();
      expect(await readPdf(currentPieceHref)).toEqual({ status: 200, hash: replacementHash });
      expect((await readPdf(retainedHref)).status).toBe(404);
      expect((await readProofHeaders(retainedHref, `"${piecePlan.hash}"`)).status).toBe(404);

      await recordEvidence(ui.army,"unlisted-finds",{ project, plan: plan.id, initial: initial.id, targeted: measured.id,
        reread: next.id, widths: [1440,390], observedQuantity: 4, added: 2, availableAfterUndo: 2,
        survivingPiece: { document: piece.id, deletedJob: pieceJob.id, page: 2, unchangedStatus: 200, changedStatus: 404 } });
    } finally {
      await deactivateOwnedItemListOrder();
      await deactivateOwnedPlanDispatch();
    }
  });

armyTest("TKFIND02 relire une seule page conserve les ouvrages des autres pages et ne conclut pas sur le plan entier",
  { session: "army", trace: "off", tags: ["critical", "development", "takeoff-worker", "local"], timeout: 300000 }, async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    await ui.app.open("/dashboard/affaires");
    const owner = await signUpWorkerOwner(ui, "TFP");
    await activateOwnedPlanDispatch();
    await activateOwnedItemListOrder();
    try {
      const dossier = await seedPlanDossier(ui, owner, [{ name: "deux-pages.pdf", pages: 2 }]);
      const [plan] = dossier.plans;
      await publishOwnedItemTemplate(dossier.setup, owner, ["Lavabo", "Vanne", "Robinet"].map((label, i) =>
        ({ id: `poste-${i}`, label, expectedUnit: "u" })));
      await acceptOwnedTemplate(ui.browser, dossier.projectId);
      const read = async (revision: number, finds: Array<{ designation: string; page: number; evidence: string }>,
        predecessor?: string, unreadablePages?: number[]) => {
        const launch = await runOwnedTakeoffCommand(owner, ["launch", dossier.projectId, dossier.planSetId, randomUUID(),
          String(revision), predecessor ? "-" : plan.id, ...(predecessor ? [predecessor] : [])]);
        expect(launch.result?.outcome).toBe("admitted");
        const job = (await readOwnedPlanJobs(dossier.projectId)).find(job => job.launch_request_id === launch.result?.requestId)!;
        await runOwnedPlanDispatch(ui, owner, dossier.projectId, { itemAnswers: { [job.id]: { finds, unreadablePages,
          ...(!unreadablePages ? { items: { Lavabo: { quantity: 1, unit: "u", page: 1 } } } : {}) } } });
        return job.id;
      };
      const first = await read(1, [{ designation: "Ancienne bouche", page: 1, evidence: "B1" },
        { designation: "Clapet conservé", page: 2, evidence: "C2" }]);
      const address = `/dashboard/affaires/${dossier.projectId}/takeoff?postes=liste`;
      await ui.app.open(address);
      const block = ui.browser.locator("#ouvrages-hors-liste");
      await expect(block).toContainText("Ancienne bouche");
      await expect(ui.screen.getByText(/2 postes sur 3 non trouvés et 2 ouvrages vus hors liste/)).toBeVisible();
      await dossier.confirm([{ ...plan, pages: [1], inactive: false }], 2);
      const second = await read(2, [{ designation: "Nouvelle bouche", page: 1, evidence: "N1" }], first);
      const pages = await dossier.setup.from("takeoff_item_answer_publications").select("pages,answer_count").eq("job_id", second).single();
      expect(pages.data).toEqual({ pages: [1], answer_count: 3 });
      await ui.app.open(address);
      await expect(block).toContainText("Nouvelle bouche");
      await expect(block).toContainText("Clapet conservé");
      await expect(block).not.toContainText("Ancienne bouche");
      await expect(ui.screen.getByText(/ne correspond probablement pas à cette liste/)).toHaveCount(0);
      await dossier.confirm([{ ...plan, pages: [1, 2], inactive: false }], 3);
      const third = await read(3, [{ designation: "Bouche rectangulaire", page: 1, evidence: "R1" }], second, [2]);
      const publication = await dossier.setup.from("takeoff_item_answer_publications").select("pages,answer_count").eq("job_id", third).single();
      expect(publication.data).toEqual({ pages: [1, 2], answer_count: 3 });
      const answers = await dossier.setup.from("takeoff_item_answers").select("searched_pages,unreadable_pages,outcome").eq("job_id", third);
      expect(answers.data).toEqual(Array.from({ length: 3 }, () => ({ searched_pages: [1], unreadable_pages: [2], outcome: "uncertain" })));
      await ui.app.open(address);
      await expect(block).toContainText("Bouche rectangulaire");
      await expect(block).toContainText("Clapet conservé");
      await expect(block).not.toContainText("Nouvelle bouche");
      await expect(block).not.toContainText("Ancienne bouche");
      await expect(ui.screen.getByText(/ne correspond probablement pas à cette liste/)).toHaveCount(0);
      await recordEvidence(ui.army, "finds-partial-plan", { first, second, third, retainedPages: [1],
        submittedPages: [1, 2], unreadablePages: [2], olderFindPage: 2, visibleFinds: 2 });
    } finally {
      await deactivateOwnedItemListOrder();
      await deactivateOwnedPlanDispatch();
    }
  });
