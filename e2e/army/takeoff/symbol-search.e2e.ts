import { openPlanSend } from "./plan-sheet-actions";
import { createHash, randomUUID } from "node:crypto";

import type { Browser } from "@e2e-dev/web";
import { createClient } from "@supabase/supabase-js";
import type { Screen } from "e2e";

import type { CountMarksView } from "@/lib/takeoff/count-marks-contracts";
import type { SymbolSearchResponse } from "@/lib/takeoff/count-marks-symbol-contracts";
import type { ItemTableLine } from "@/lib/takeoff/item-table";
import { apiRequest, recordEvidence } from "../critical/fixtures";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { isOwnedLoopback } from "../local/owned-business-inputs";
import { describe, expect, nativeTest as test } from "./native-ui";
import { setPosteHighlightAside } from "./count-marks-support";
import { countOwnedReceipts, readOwnedLines, seedItemSendAffaire, seedRetainDestination } from "./poste-send-support";
import {
  ANNEX_ORACLE, EXAMPLE, FALSE_POSITIVE, LEGEND_COPY, MANUAL, OUTSIDE, RASTER_ORACLE, SYMBOL_SHEET, VECTOR_ORACLE,
  PILOT_LOOKALIKES, REVIEW_EQUIPMENT, REVIEW_EXAMPLE, REVIEW_LEGEND, REVIEW_LOOKALIKE, symbolSearchPdf,
} from "./symbol-search-support";

const OPTIONS = { session: "army", trace: "off" as const, tags: ["critical", "local"], timeout: 240_000 };
const LABEL = "Vanne d’isolement";
const ANNEX_MISSING = { ...MANUAL, page: 7 };
type Envelope<T> = { data: T; error?: { message?: string } };
type Point = { x: number; y: number };

const readingFrame = '[data-testid="poste-detail-plan"]';
// The plan lies on the whole canvas, under the floating panels, and is fitted and centred where none of them covers it:
// the area the screen exposes (`data-workshop-fit-area`). Fitted, the sheet fills that area on one side (zoom 1) and is
// centred in it (x and y 0); a mark brought into view is brought to its centre.
const viewOfPlan = (browser: Browser) => browser.evaluate((frame) => {
  const area = document.querySelector(`${frame} [data-workshop-fit-area]`)!.getBoundingClientRect();
  const paper = document.querySelector(`${frame} canvas[role="img"]:not([hidden])`)!.getBoundingClientRect();
  return { zoom: Math.max(paper.width / area.width, paper.height / area.height),
    x: paper.left + paper.width / 2 - (area.left + area.width / 2), y: paper.top + paper.height / 2 - (area.top + area.height / 2) };
}, readingFrame);

// Reading the saved search adds tools beside the disclosure. Open it from the keyboard once the result is loaded.
async function showSavedSearch(screen: Screen) {
  const report = screen.getByTestId("symbol-search-report");
  await expect(report).toBeAttached();
  await screen.getByRole("button", "Repères du poste", { exact: true, expanded: false }).press("Enter");
  await expect(report).toBeVisible();
}

const distance = (mark: Point, point: Point) =>
  Math.hypot(mark.x * SYMBOL_SHEET.width - point.x, mark.y * SYMBOL_SHEET.height - point.y);

const previewInk = (browser: Browser, markId: string) => browser.evaluate((markId) => {
  const preview = document.querySelector<HTMLCanvasElement>(`[data-mark="${markId}"][data-testid="repere-ligne"] [data-testid="symbol-review-candidate"] canvas`);
  if (!preview) return { red: 0, dark: 0 };
  const pixels = preview.getContext("2d")!.getImageData(0, 0, preview.width, preview.height).data;
  let red = 0, dark = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    if (pixels[i] > 170 && pixels[i + 1] < 100 && pixels[i + 2] < 100) red++;
    if (pixels[i] < 90 && pixels[i + 1] < 90 && pixels[i + 2] < 90) dark++;
  }
  return { red, dark };
}, markId);

const pilotEquipment = [
  { family: "valve", label: LABEL, drawings: "Vannes", slug: "", tags: "SYMTP" },
  { family: "diffuser", label: "Bouche de soufflage", drawings: "Bouches-de-soufflage", slug: "cvc-", tags: "CVCTP" },
] as const;
const pilotCases = pilotEquipment.flatMap((equipment) => (["vector", "raster"] as const).map((mode) => ({ equipment, mode })));

describe("Recherche de symboles par exemple", () => {
  for (const { equipment, mode } of pilotCases) {
    const { label, family, slug } = equipment;
    test(`SYMBOLE-ATELIER-${slug}${mode} transfère le comptage vérifié au devis à 500 € HT`, OPTIONS, async ({ ui }) => {
      const { app, army, browser, screen } = ui;
      const useWebMcp = process.env.E2E_ARMY_NATIVE_WEBMCP === "1";
      const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: `${equipment.tags}${mode === "vector" ? "V" : "R"}` });
      const name = `${equipment.drawings}-pilote-${mode}-indice-B.pdf`;
      const pdf = await symbolSearchPdf(mode, [...REVIEW_EQUIPMENT, REVIEW_LEGEND, ...PILOT_LOOKALIKES], family);
      const fixture = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-SYMBOLE-PILOTE-${mode}`, labels: [label],
        dpgfLabels: [label], referenceQuantities: { [label]: 8 },
        plans: [{ name, revision: "B", pdf, measures: mode === "vector" ? { [label]: { quantity: 12, page: 2 } } : {} }] });
      const itemId = fixture.items[label];
      const [plan] = fixture.plans;
      const destination = await seedRetainDestination(fixture.projectId, itemId, owner.tenantId, owner.userId, 8,
        { label: label, pu: 5000, saleCoefficientFo: 1 });
      const root = `/dashboard/affaires/${fixture.projectId}/takeoff`;
      const api = `/api/affaires/${fixture.projectId}/takeoff`;
      const report = ui.locator('[data-testid="symbol-search-report"]');
      const candidateProof = ui.locator('[data-testid="symbol-proof"]');
      const proofFold = ui.locator('[data-testid="reperes-preuve"]');
      const proofSummary = ui.locator('[data-testid="reperes-preuve"] > summary');
      const row = (id: string) => ui.locator(`[data-testid="repere-ligne"][data-mark="${id}"]`);
      await app.open(`${root}?revue=affaire`);
      if (mode === "vector") {
        await screen.getByRole("button", "Vue du plan", { exact: true }).click();
        await screen.getByRole("button", "Comptage des symboles", { exact: true }).click();
      } else {
        await screen.getByRole("button", `Compter les symboles de « ${label} »`, { exact: true }).click();
      }
      await expect(screen.getByRole("img", `${name}, page 2`, { exact: true })).toBeVisible();
      const workshop = await browser.url();

      async function drawLegend(buttonName: string) {
        await screen.getByRole("button", buttonName, { exact: true }).click();
        const area = await browser.evaluate(async ({ frame, point, size }) => {
          const selector = `${frame} [data-testid="symbol-search-rectangle"]`;
          let previous: DOMRect | null = null;
          const deadline = performance.now() + 10_000;
          while (performance.now() < deadline) {
            await new Promise(requestAnimationFrame);
            const overlay = document.querySelector(selector);
            const sheet = overlay?.getBoundingClientRect() ?? null;
            if (sheet && previous && sheet.left === previous.left && sheet.top === previous.top && sheet.width === previous.width && sheet.height === previous.height) {
              const x0 = sheet.left + sheet.width * (point.x - 16) / size.width;
              const x1 = sheet.left + sheet.width * (point.x + 16) / size.width;
              const y0 = sheet.top + sheet.height * (point.y - 15) / size.height;
              const y1 = sheet.top + sheet.height * (point.y + 13) / size.height;
              if (overlay?.contains(document.elementFromPoint(x0, y0)) && overlay.contains(document.elementFromPoint(x1, y1))) {
                return { x0, x1, y0, y1 };
              }
            }
            previous = sheet;
          }
          throw new Error("Le cadre de légende n'est pas accessible sur la feuille affichée.");
        }, { frame: readingFrame, point: REVIEW_LEGEND, size: SYMBOL_SHEET });
        await browser.mouse.move(area.x0, area.y0);
        await browser.mouse.down();
        await browser.mouse.move(area.x1, area.y1);
        await browser.mouse.up();
        await expect(ui.locator('[data-testid="symbol-search-rectangle"]')).toHaveCount(0);
      }
      await drawLegend("Encadrer le symbole");
      await drawLegend("Exclure une zone de légende");
      if (useWebMcp) {
        await expect.poll(async () => (await browser.webmcp.tools()).map(({ name }) => name)).toContain("proposer_reperes_metre");
        type Box = { x0: number; y0: number; x1: number; y1: number };
        const shown: { current?: { poste: string; reponse: string; page: number; exemple: { cadre: Box; equipement: boolean } } } = {};
        await expect.poll(async () => shown.current = await browser.webmcp.callTool("lire_feuille_comptage", {}) as typeof shown.current)
          .toMatchObject({ poste: itemId, reponse: expect.any(String), page: 2, plan: name, exemple: { cadre: expect.any(Object) } });
        const current = shown.current!;
        const exemple = current.exemple;
        expect(await browser.webmcp.callTool("proposer_reperes_metre", { poste: current.poste, reponse: current.reponse, page: 7, exemple }))
          .toMatchObject({ erreur: expect.any(String) });
        // The agent only frames the example in draft: the member starts the search, which records the proposals to review.
        expect(await browser.webmcp.callTool("proposer_reperes_metre", { poste: current.poste, reponse: current.reponse, page: current.page, exemple }))
          .toMatchObject({ etat: "exemple_a_verifier" });
      }
      await screen.getByRole("button", "Rechercher les occurrences", { exact: true }).click();
      await expect(report).toBeVisible({ timeout: 60_000 });
      const search = (await apiRequest<Envelope<SymbolSearchResponse>>(browser, "GET", `${api}/count-marks/symbol-search?poste=${itemId}`)).body.data;
      const [{ answerId, pages, sha256 }] = search.report.plans;
      expect(sha256).toBe(plan.digest);
      expect(pages.map(({ page, status }) => [page, status])).toEqual([[2, mode], [7, mode]]);
      const readPage = async (page: number, states = "") => {
        const result = await apiRequest<Envelope<CountMarksView>>(browser, "GET", `${api}/count-marks?reponse=${answerId}&page=${page}${states}`);
        expect(result.status).toBe(200);
        return result.body.data;
      };
      expect((await readPage(2)).summary).toMatchObject({ retained: 0, quantity: null });
      const readCount = () => browser.webmcp.callTool("lire_bilan_comptage", {});
      if (useWebMcp) {
        await expect.poll(readCount).toMatchObject({
          indice: "B", retenus: 0, aVerifier: 12, quantitePlan: null, quantiteRecherche: null, totalPages: 2,
          pages: [{ page: 2, detections: 7 }, { page: 7, detections: 5 }],
        });
      }
      const controlStarted = performance.now();
      const decisions: Array<{ id: string; page: number; retained: boolean }> = [];
      for (const page of [2, 7]) {
        await report.getByRole("button", new RegExp(`Page ${page} -`)).click();
        await expect(screen.getByRole("img", `${name}, page ${page}`, { exact: true })).toBeVisible();
        const { marks } = await readPage(page);
        const equipment = REVIEW_EQUIPMENT.filter((point) => point.page === page);
        const lookalikes = PILOT_LOOKALIKES.filter((point) => point.page === page);
        for (const point of equipment) expect(marks.filter((mark) => distance(mark, point) < 8)).toHaveLength(1);
        for (const mark of marks) {
          const keep = equipment.some((point) => distance(mark, point) < 8);
          expect(keep || lookalikes.some((point) => distance(mark, point) < 8)).toBe(true);
          // The row selects its mark and brings it into view; the window's foot holds its proof (folded) and its gestures.
          await row(mark.markId).click();
          if (await proofFold.getAttribute("open") === null) await proofSummary.click();
          await expect(candidateProof).toContainText(`${name}, page ${page} - indice B`);
          await expect(candidateProof).toContainText("Entrée de légende");
          await expect(candidateProof).toContainText(label);
          const gestures = screen.getByRole("group", "Gestes sur le repère", { exact: true });
          if (keep) {
            await gestures.getByRole("button", "Retenir", { exact: true }).click();
          } else {
            await gestures.getByRole("button", "Retirer", { exact: true }).click();
            const dialog = screen.getByRole("dialog");
            await dialog.getByRole("radio", "Pas ce poste").click();
            await dialog.getByRole("button", "Retirer le repère", { exact: true }).click();
          }
          decisions.push({ id: mark.markId, page, retained: keep });
        }
        await report.getByRole("button", "Vérifier cette page", { exact: true }).click();
        await screen.getByRole("button", `Enregistrer (${marks.length + 1})`, { exact: true }).click();
        await expect.poll(async () => (await readPage(page)).summary.pages.find((entry) => entry.page === page)?.state).toBe("verified");
      }
      const controlMs = Math.round(performance.now() - controlStarted);
      expect(decisions.filter(({ retained }) => retained)).toHaveLength(10);
      expect(decisions.filter(({ retained }) => !retained)).toHaveLength(2);
      const comparison = ui.locator('[data-testid="symbol-count-dpgf"]');
      await expect(comparison).toContainText("Comptage vérifié 10 u");
      await expect(comparison).toContainText("Référence DPGF 8 u");
      await expect(comparison).toContainText("Écart +2 u");
      if (useWebMcp) {
        await expect.poll(readCount).toMatchObject({
          pagesVerifiees: 2, retenus: 10, retires: 2, aVerifier: 0, quantitePlan: 10, prochainePage: null,
        });
      }
      const confirmed = await app.screenshot(`symbole-atelier-${slug}${mode}-dpgf`);
      await screen.getByRole("link", "Confirmer le comptage du poste sur ce plan", { exact: true }).click();
      const measure = `${api}/items/measures/${answerId}`;
      const offered = (await apiRequest<Envelope<{ verified_count: { revision: string } }>>(browser, "GET", measure)).body.data;
      expect(offered.verified_count).toMatchObject({ quantity: 10, gap: 2, gap_required: true });
      const dropPage = `update public.takeoff_preparations set draft=jsonb_set(draft,'{sources,0,pages}','[2]'::jsonb),
        revision=revision+1,confirmed_snapshot=null,confirmed_at=null,confirmed_by=null where project_id='${fixture.projectId}';`;
      if (family === "valve" && mode === "vector") {
        const tryRetentionAfter = async (label: string, change: string) => (await querySql(`begin;
          ${change}
          set local "request.jwt.claims"='{"role":"authenticated","sub":"${owner.userId}"}';
          set local "request.jwt.claim.sub"='${owner.userId}';
          set local "request.jwt.claim.role"='authenticated';
          set local role authenticated;
          select public.retain_takeoff_measure('${owner.tenantId}','${fixture.projectId}','${answerId}','${randomUUID()}',
            jsonb_build_object('revision','${offered.verified_count.revision}','quantity_source','verified_count',
              'gap_checked',true,'rules_checked',false,'proof_checked',false)) ->> 'outcome';
          rollback;`).catch((error: unknown) => { throw new Error(label, { cause: error }); })).at(-1);
        expect(await tryRetentionAfter("Confirmer après avoir retiré une page", dropPage)).toBe("stale");
        expect(await tryRetentionAfter("Confirmer après le dépôt d'un autre indice", `set local session_replication_role=replica;
          insert into public.plan_files(tenant_id,plan_set_id,file_path,file_name,file_type,file_size_bytes,page_count,metadata)
          select tenant_id,plan_set_id,file_path||'.indice-c','Vannes-pilote-vector-indice-C.pdf',file_type,file_size_bytes,page_count,
            jsonb_build_object('revision','C') from public.plan_files where id='${plan.fileId}';
          set local session_replication_role=origin;`)).toBe("stale");
        expect(await tryRetentionAfter("Confirmer après une recherche qui laisse une feuille sélectionnée sans lecture", `
          set local session_replication_role=replica;
          update public.takeoff_count_mark_commands set result=jsonb_set(result,'{report,plans,0,pages}',
            result#>'{report,plans,0,pages}'||'[{"page":3,"status":"not_read","matches":0}]'::jsonb)
          where tenant_id='${owner.tenantId}' and project_id='${fixture.projectId}' and result->>'symbol_item_id'='${itemId}';
          set local session_replication_role=origin;`)).toBe("stale");
        expect(await tryRetentionAfter("Confirmer après une modification documentaire", `update public.takeoff_preparations set draft=jsonb_set(draft,'{sources}',draft->'sources'||jsonb_build_array(
          (draft#>'{sources,0}')||jsonb_build_object('kind','dpgf','document_id','${randomUUID()}','document_name','DPGF fictive.pdf'))),
          revision=revision+1,confirmed_snapshot=null,confirmed_at=null,confirmed_by=null where project_id='${fixture.projectId}';`)).toBe("applied");
      }
      const refused = await apiRequest(browser, "POST", measure, { intent_key: randomUUID(), acknowledgement: {
        revision: offered.verified_count.revision, quantity_source: "verified_count", gap_checked: false, proof_checked: false, rules_checked: false,
      } });
      expect(refused.status).toBe(409);
      await screen.getByRole("button", "Retenir le comptage vérifié (10 u)", { exact: true }).click();
      const retention = screen.getByRole("dialog", "Retenir cette mesure", { exact: true });
      await expect(retention).toContainText("Comptage vérifié - 10 u");
      await expect(retention).toContainText("Écart à la DPGF - 2 u de plus, soit +25 %");
      const retain = retention.getByRole("button", "Retenir cette mesure", { exact: true });
      await expect(retain).toBeDisabled();
      await retention.getByRole("checkbox", /écart/i).check();
      await retain.click();
      await expect(screen.getByText("Comptage vérifié retenu - 10 u", { exact: true })).toBeVisible();
      expect(await querySql(`select quantity_source from public.takeoff_item_answer_decisions where answer_id = '${answerId}';`))
        .toEqual(["verified_count"]);
      if (family === "valve" && mode === "vector") {
        const pending = `select count(*) from private.takeoff_item_send_resolved_parts('${owner.tenantId}','${fixture.projectId}',
          '${plan.jobId}',array[2,7]) part where part->>'answer_id'='${answerId}' and part->>'kind'='verified_count';`;
        const counts = await querySql(`begin; ${pending} ${dropPage} ${pending}
          select quantity_source from public.takeoff_item_answer_decisions where answer_id='${answerId}'; rollback;`);
        expect(counts).toEqual(["1", "0", "verified_count"]);
      }
      expect((await readOwnedLines(fixture.projectId)).find(({ id }) => id === destination.line)?.quantity).toBe(8);
      await app.open(root);
      await openPlanSend(screen, name);
      const send = screen.getByRole("dialog", `Envoyer le plan « ${name} » au devis`, { exact: true });
      const contribution = send.getByTestId(`item-send-line-${itemId}-dpgf`);
      await expect(contribution).toContainText("10 u");
      await expect(contribution).toContainText("Comptage vérifié");
      // The gap is read on the line it concerns, named for what it is.
      await expect(contribution).toContainText("DPGF 8 u - écart 25 %");
      const reconciliation = send.getByRole("checkbox", /vérifié le rapprochement/);
      if (await reconciliation.count()) await reconciliation.check();
      // The confirmation names the items and the estimate, no longer the plan: the dialog shows which plan is sent.
      await expect(send.getByText(name, { exact: true })).toBeVisible();
      await send.getByRole("button", /^Envoyer \d+ postes? dans /).click();
      await expect(browser).toHaveURL(new RegExp(`/dashboard/estimates/${destination.version}/edit`), { timeout: 60_000 });
      const persisted = (await readOwnedLines(fixture.projectId)).find(({ id }) => id === destination.line);
      expect(persisted?.quantity).toBe(10);
      expect(await countOwnedReceipts(fixture.projectId)).toBe(1);
      expect(await querySql(`select jsonb_build_array(pu_ht_cents, line_total_ht_cents) from public.estimate_items
        where id = '${destination.line}' and version_id = '${destination.version}';`)).toEqual(["[5000, 50000]"]);
      await expect(ui.locator(`[data-estimate-item-id="${destination.line}"]`)).toContainText(/500,00\s*€/);
      const editor = await app.screenshot(`symbole-atelier-${slug}${mode}-devis`);

      await app.open(workshop);
      await expect(screen.getByRole("img", `${name}, page 2`, { exact: true })).toBeVisible();
      const first = decisions.find(({ page, retained }) => page === 2 && retained)!;
      await expect(row(first.id)).toContainText("Retenu");
      await row(first.id).click();
      await proofSummary.click();
      await expect(candidateProof).toContainText("Entrée de légende");
      const removed = await Promise.all([2, 7].map((page) => readPage(page, "&etats=removed")));
      expect(removed.flatMap(({ marks }) => marks.map(({ markId, reasonCode }) => [markId, reasonCode])).sort())
        .toEqual(decisions.filter(({ retained }) => !retained).map(({ id }) => [id, "not_this_item"]).sort());
      await recordEvidence(army, `SYMBOLE-ATELIER-${slug}${mode}`, { report: search.report, source: useWebMcp ? "WebMCP" : "interface",
        controlMs, decisions, amounts: { measured: 10, dpgf: 8, difference: 2, unitHtCents: 5000, totalHtCents: 50000 }, screenshots: [confirmed, editor] });
    });
  }

  for (const mode of ["vector", "raster"] as const) {
    const digital = mode === "vector";
    test(`SYMBOLE-${mode} encadre, recherche, corrige et vérifie le comptage d’un poste`, OPTIONS, async ({ ui }) => {
      const { app, army, browser, screen } = ui;
      const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: digital ? "SYMVECT" : "SYMSCAN" });
      const oracle = digital ? VECTOR_ORACLE : RASTER_ORACLE;
      const name = digital ? "P-101-indice-B.pdf" : "P-202-indice-C.pdf";
      const pdf = await symbolSearchPdf(mode, [EXAMPLE, LEGEND_COPY, FALSE_POSITIVE, OUTSIDE, ...oracle]);
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const loading = pdfjs.getDocument({ data: new Uint8Array(pdf) });
      try {
        const document = await loading.promise;
        const page = await document.getPage(2);
        const operators = (await page.getOperatorList()).fnArray;
        expect(operators.includes(pdfjs.OPS.constructPath)).toBe(digital);
        if (!digital) {
          expect((await page.getTextContent()).items).toHaveLength(0);
          expect(operators).toContain(pdfjs.OPS.paintImageXObject);
        }
      } finally {
        await loading.destroy();
      }
      const older = digital ? "P-101-indice-A.pdf" : null;
      const annex = digital ? "Annexe-indice-B.pdf" : null;
      const fixture = await seedItemSendAffaire(owner, {
        name: `${army.runPrefix}-SYMBOLE-${mode}`, labels: [LABEL],
        ...(older && { initiallyDistinct: [older, name] }),
        plans: [
          { name, revision: digital ? "B" : "C", pdf, measures: { [LABEL]: { quantity: 9, page: 2 } } },
          ...(annex && older ? [
            { name: annex, revision: "B", pdf: await symbolSearchPdf("vector", [...ANNEX_ORACLE, ANNEX_MISSING]), measures: { [LABEL]: { quantity: 9, page: 2 } } },
            { name: older, revision: "A", pdf: await symbolSearchPdf("vector", [{ ...FALSE_POSITIVE, x: 325 }]), measures: { [LABEL]: { quantity: 9, page: 2 } } },
          ] : []),
        ],
      });
      const mainPlan = fixture.plans[0];
      if (older) {
        const old = fixture.plans.find((plan) => plan.name === older)!;
        const decision = JSON.stringify([{ left: { document_id: old.fileId, content_hash: old.digest },
          right: { document_id: mainPlan.fileId, content_hash: mainPlan.digest }, choice: "right" }]);
        await querySql(`update public.takeoff_preparations set draft = jsonb_set(draft, '{plan_revision_decisions}', '${decision}'::jsonb),
          revision = revision + 1, confirmed_snapshot = null, confirmed_at = null, confirmed_by = null
          where project_id = '${fixture.projectId}';
          -- This outdated answer has already left the takeoff. Only its state is needed by the search.
          begin;
          set local session_replication_role = replica;
          update public.takeoff_jobs set status = 'applied' where id = '${old.jobId}';
          commit;`);
      }
      const itemId = fixture.items[LABEL];
      const detail = `/dashboard/affaires/${fixture.projectId}/takeoff?poste=${itemId}&plan=${mainPlan.fileId}&page=2`;
      const base = `/api/affaires/${fixture.projectId}/takeoff/count-marks`;
      const report = ui.locator('[data-testid="symbol-search-report"]');
      const grid = screen.getByRole("listbox", "Repères du poste sur la page");
      const summary = ui.locator('[data-testid="reperes-quantite"]');
      await app.open(detail);
      const frame = '[data-testid="poste-detail-plan"]';
      await expect(screen.getByRole("img", `${name}, page 2`, { exact: true })).toBeVisible();
      // The search's rectangles are drawn on the sheet fitted: the poste's highlight would bring its elements first.
      await setPosteHighlightAside(screen);

      async function screenPoint(point: Point) {
        return browser.evaluate(({ frame, point, size }) => {
          const canvas = document.querySelector<HTMLElement>(`${frame} canvas[role="img"]:not([hidden])`)!;
          const rect = canvas.getBoundingClientRect();
          return { x: rect.left + rect.width * point.x / size.width, y: rect.top + rect.height * point.y / size.height };
        }, { frame, point, size: SYMBOL_SHEET });
      }
      async function drawRectangle(point: Point) {
        await expect(ui.locator('[data-testid="symbol-search-rectangle"]')).toBeVisible();
        const from = await screenPoint({ x: point.x - 16, y: point.y - 15 });
        const to = await screenPoint({ x: point.x + 16, y: point.y + 13 });
        await browser.mouse.move(from.x, from.y);
        await browser.mouse.down();
        await browser.mouse.move(to.x, to.y);
        await browser.mouse.up();
        await expect(ui.locator('[data-testid="symbol-search-rectangle"]')).toHaveCount(0);
      }

      // From 64rem the search's card stands beside « Symboles identiques », across the top of the sheet where the example
      // and the legend are printed: the sheet is dragged down, clear of it, as one would before framing a symbol there.
      const blank = await screenPoint({ x: 320, y: 300 }), example = await screenPoint(EXAMPLE);
      await browser.mouse.move(blank.x, blank.y);
      await browser.mouse.down();
      for (const step of [30, 90, 160]) await browser.mouse.move(blank.x, blank.y + step);
      await browser.mouse.up();
      await expect.poll(async () => (await screenPoint(EXAMPLE)).y - example.y).toBeGreaterThan(120);
      await screen.getByRole("button", "Encadrer le symbole", { exact: true }).click();
      await drawRectangle(EXAMPLE);
      if (digital) {
        await screen.getByRole("button", "Exclure une zone de légende", { exact: true }).click();
        await drawRectangle(LEGEND_COPY);
      }
      await screen.getByRole("button", "Rechercher les occurrences", { exact: true }).click();
      await expect(report).toBeVisible({ timeout: 60_000 });
      const readSearch = async () => {
        const result = await apiRequest<Envelope<SymbolSearchResponse>>(browser, "GET", `${base}/symbol-search?poste=${itemId}`);
        expect(result.status).toBe(200);
        return result.body.data;
      };
      const search = await readSearch();
      const plan = search.report.plans.find((entry) => entry.fileId === mainPlan.fileId)!;
      expect(plan).toMatchObject({ sha256: mainPlan.digest, revision: digital ? "B" : "C" });
      expect(plan.pages.map(({ page, status }) => [page, status])).toEqual([[2, mode], [7, mode]]);
      expect(search.report.elapsedMs).toBeGreaterThan(0);
      const readResponse = (answerId: string, page: number, suffix = "") =>
        apiRequest<Envelope<CountMarksView>>(browser, "GET", `${base}?reponse=${answerId}&page=${page}${suffix}`);
      const read = async (answerId: string, page: number, suffix = "") => {
        const result = await readResponse(answerId, page, suffix);
        expect(result.status).toBe(200);
        return result.body.data;
      };
      expect((await readResponse(plan.answerId, OUTSIDE.page)).status).toBe(404);

      const initialPages = [await read(plan.answerId, 2), await read(plan.answerId, 7)];
      const measured = initialPages.flatMap(({ page, marks }) => marks.map((mark) => ({ ...mark, page })));
      const legend = measured.filter((mark) => mark.page === 2 && distance(mark, LEGEND_COPY) <= 8);
      expect(legend).toHaveLength(digital ? 0 : 1);
      expect(measured.every((mark) => mark.state === "proposed" && mark.proposals.length === 1)).toBe(true);
      expect(measured.filter((mark) => mark.page === 2 && distance(mark, EXAMPLE) <= 8)).toHaveLength(0);
      if (!digital) {
        const nearby = { x: LEGEND_COPY.x + 10, y: LEGEND_COPY.y + 10 };
        // The plan's own tool: the open window repeats it in « Outils des repères ».
        await screen.getByRole("toolbar", "Outils du plan", { exact: true }).getByRole("button", "Ajouter un repère", { exact: true }).click();
        const location = await screenPoint(nearby);
        await browser.mouse.move(location.x, location.y);
        await browser.mouse.down();
        await browser.mouse.up();
        await screen.getByRole("button", "Enregistrer (1)", { exact: true }).click();
        await expect.poll(async () => (await read(plan.answerId, 2)).marks.some((mark) => mark.origin === "manual" && distance(mark, nearby) < 3)).toBe(true);
        await screen.getByRole("button", "Exclure une zone de légende", { exact: true }).click();
        await drawRectangle(LEGEND_COPY);
        await expect(screen.getByText("2 repères dans les zones de légende", { exact: true })).toBeVisible();
        await screen.getByRole("button", "Écarter les repères de la légende", { exact: true }).click();
        const exclusion = screen.getByRole("alertdialog");
        await exclusion.getByRole("button", "Annuler", { exact: true }).click();
        expect((await read(plan.answerId, 2, "&etats=removed")).marks).toHaveLength(0);
        await screen.getByRole("button", "Écarter les repères de la légende", { exact: true }).click();
        await exclusion.getByRole("button", "Écarter avec le motif Légende ou détail", { exact: true }).click();
        await screen.getByRole("button", "Enregistrer (2)", { exact: true }).click();
        await expect.poll(async () => (await read(plan.answerId, 2, "&etats=removed")).marks
          .filter(({ reasonCode }) => reasonCode === "legend_or_detail").length).toBe(2);
        const removedLegend = (await read(plan.answerId, 2, "&etats=removed")).marks;
        expect(removedLegend.map(({ markId }) => markId)).toContain(legend[0].markId);
        expect(removedLegend.some((mark) => mark.origin === "manual" && distance(mark, nearby) < 3)).toBe(true);
        await screen.getByRole("button", "Relancer la recherche", { exact: true }).click();
        await expect(report).toContainText("0 nouveaux repères proposés", { timeout: 60_000 });
        expect((await readSearch()).report.exclusions).toHaveLength(1);
      }
      const marks = measured.filter((mark) => !legend.includes(mark));
      if (!digital) expect(marks.some((mark) => mark.page === 7 && mark.proposals[0].method === "symbol_keypoints")).toBe(true);
      const expected = new Set(oracle);
      const falsePositives: typeof marks = [];
      for (const mark of marks) {
        const matched = [...expected].find((point) => point.page === mark.page && distance(mark, point) <= 8);
        if (matched) expected.delete(matched);
        else falsePositives.push(mark);
      }
      const missing = [...expected];
      expect(missing).toEqual([MANUAL]);
      expect(falsePositives).toHaveLength(1);
      expect(distance(falsePositives[0], FALSE_POSITIVE)).toBeLessThan(8);
      expect(initialPages[0].summary.quantity).toBeNull();

      const first = marks.find((mark) => mark.page === 2 && distance(mark, oracle[0]) <= 8)!;
      const markRow = (id: string) => ui.locator(`[data-testid="repere-ligne"][data-mark="${id}"]`);
      if (!digital) await expect.poll(async () => (await previewInk(browser, first.markId)).dark).toBeGreaterThan(10);
      await markRow(first.markId).click();
      await expect(markRow(first.markId)).toHaveAttribute("aria-selected", "true");
      const alignment = () => browser.evaluate(({ frame, id, point, size }) => {
        // A selected mark is brought to the middle of what the member sees: the area no floating panel covers.
        const shell = document.querySelector(`${frame} [data-workshop-fit-area]`)!.getBoundingClientRect();
        const paper = document.querySelector(`${frame} canvas[role="img"]:not([hidden])`)!.getBoundingClientRect();
        const pin = document.querySelector(`[data-testid="repere"][data-mark="${id}"]`)?.getBoundingClientRect();
        if (!pin) return { scale: paper.width, horizontal: 10000, vertical: 10000, planDistance: 10000 };
        const x = pin.left + pin.width / 2, y = pin.top + pin.height / 2;
        return { scale: paper.width, horizontal: Math.abs(x - (shell.left + shell.width / 2)),
          vertical: Math.abs(y - (shell.top + shell.height / 2)), planDistance: Math.hypot(
            (x - paper.left) / paper.width * size.width - point.x, (y - paper.top) / paper.height * size.height - point.y) };
      }, { frame, id: first.markId, point: oracle[0], size: SYMBOL_SHEET });
      await expect.poll(async () => Math.max((await alignment()).horizontal, (await alignment()).vertical)).toBeLessThan(3);
      const beforeZoom = await alignment();
      await screen.getByRole("button", "Zoom avant", { exact: true }).click();
      await markRow(first.markId).click();
      await expect.poll(async () => (await alignment()).scale).toBeGreaterThan(beforeZoom.scale * 1.15);
      await expect.poll(async () => (await alignment()).planDistance).toBeLessThan(8);
      await expect.poll(async () => Math.max((await alignment()).horizontal, (await alignment()).vertical)).toBeLessThan(3);
      await screen.getByRole("button", "Ajuster", { exact: true }).click();

      for (const mark of marks.filter((mark) => mark.page === 2 && mark !== falsePositives[0])) {
        await markRow(mark.markId).click();
        await grid.press("r");
      }
      await markRow(falsePositives[0].markId).click();
      await grid.press("Delete");
      const dialog = screen.getByRole("dialog");
      await dialog.getByRole("radio", "Pas ce poste").click();
      await dialog.getByRole("button", "Retirer le repère", { exact: true }).click();
      await screen.getByRole("button", "Ajuster", { exact: true }).click();
      const marksPanel = screen.getByRole("button", "Repères du poste", { exact: true });
      await marksPanel.click();
      // The plan's own « Ajouter un repère » (the window repeats it when open).
      await screen.getByRole("toolbar", "Outils du plan", { exact: true }).getByRole("button", "Ajouter un repère", { exact: true }).click();
      const missingPoint = await screenPoint(MANUAL);
      await browser.mouse.move(missingPoint.x, missingPoint.y);
      await browser.mouse.down();
      await browser.mouse.up();
      if (await marksPanel.getAttribute("aria-expanded") !== "true") await marksPanel.click();
      await expect(grid).toContainText("ajouté par vous");
      await expect(report.getByRole("button", "Vérifier cette page", { exact: true })).toBeEnabled();
      await grid.press("p");
      await screen.getByRole("button", "Enregistrer (5)", { exact: true }).click();
      await expect.poll(async () => (await read(plan.answerId, 2)).summary.verifiedPages).toBe(1);

      async function verifyPage(answerId: string, page: number, count: number) {
        const view = await read(answerId, page);
        for (const mark of view.marks) {
          await markRow(mark.markId).click();
          await grid.press("r");
        }
        // Selecting a candidate can repaint the plan. The verification button becomes available when the page is drawn.
        await report.getByRole("button", "Vérifier cette page", { exact: true }).click();
        await screen.getByRole("button", `Enregistrer (${count + 1})`, { exact: true }).click();
        await expect.poll(async () => (await read(answerId, page)).summary.pages.find((entry) => entry.page === page)?.state).toBe(count ? "verified" : "no_mark_retained");
      }

      const mainPages = ui.locator(`[data-plan="${plan.fileId}"]`);
      await mainPages.getByRole("button", /Page 7 - /).click();
      await expect(screen.getByRole("img", `${name}, page 7`, { exact: true })).toBeVisible();
      if (!annex) {
        await verifyPage(plan.answerId, 7, 1);
        await expect(summary).toHaveText("4 u");
      }

      if (annex && older) {
        const additional = search.report.plans.find((entry) => entry.planName === annex)!;
        const replaced = search.report.plans.find((entry) => entry.planName === older)!;
        expect(replaced.pages.map(({ status }) => status)).toEqual(["revision", "revision"]);
        expect((await read(replaced.answerId, 2)).marks).toHaveLength(0);
        const annexPages = ui.locator(`[data-plan="${additional.fileId}"]`);
        await app.open(`${detail.replace(/page=2$/, "page=7")}&postePlan=${plan.planKey}`);
        await showSavedSearch(screen);
        const guided = screen.getByRole("region", "Revue guidée des symboles");
        await guided.getByRole("button", "Revoir les candidats", { exact: true }).click();
        await screen.getByRole("button", "Zoom avant", { exact: true }).click();
        await expect.poll(async () => (await viewOfPlan(browser)).zoom).toBeGreaterThan(1.2);
        const sourceZoom = (await viewOfPlan(browser)).zoom;
        await guided.getByRole("button", "Retenir ce candidat", { exact: true }).click();
        await expect(guided).toContainText("Enregistrez les décisions pour passer au plan suivant.");
        expect((await read(plan.answerId, 7)).marks[0].state).toBe("proposed");
        await guided.getByRole("button", "Vérifier cette page", { exact: true }).click();
        await screen.getByRole("button", "Enregistrer (2)", { exact: true }).click();
        await expect.poll(async () => (await read(plan.answerId, 7)).summary.pages.find(({ page }) => page === 7)?.state).toBe("verified");
        await expect(browser).toHaveURL(new RegExp(`[?&]postePlan=${additional.planKey}(?:&|$)`));
        await expect(screen.getByRole("img", `${annex}, page 2`, { exact: true })).toBeVisible();
        const annexPage = await read(additional.answerId, 2);
        expect(annexPage.marks.map((mark) => distance(mark, ANNEX_ORACLE[0]))[0]).toBeLessThan(8);
        await expect(ui.locator('[data-testid="symbol-review-current"]')).toHaveAttribute("data-mark", annexPage.marks[0].markId);
        await expect.poll(async () => Math.abs((await viewOfPlan(browser)).zoom - sourceZoom)).toBeLessThan(0.02);
        await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Retenir ce candidat");
        await guided.getByRole("button", "Retenir ce candidat", { exact: true }).click();
        await expect(screen.getByRole("img", `${annex}, page 7`, { exact: true })).toBeVisible();
        await guided.getByRole("button", "Quitter la revue guidée", { exact: true }).click();
        await annexPages.getByRole("button", /Page 2 - 1 détection/).click();
        await report.getByRole("button", "Vérifier cette page", { exact: true }).click();
        await screen.getByRole("button", "Enregistrer (2)", { exact: true }).click();
        await expect.poll(async () => (await read(additional.answerId, 2)).summary.pages.find(({ page }) => page === 2)?.state).toBe("verified");
        const priority = report.getByRole("region", "Feuilles à contrôler en priorité");
        await priority.getByRole("button", /Page 7 - 0 détections/).click();
        await expect(screen.getByRole("img", `${annex}, page 7`, { exact: true })).toBeVisible();
        const highlight = screen.getByRole("button", "Surbrillance du poste", { exact: true });
        if ((await highlight.getAttribute("aria-pressed")) === "false") await highlight.click();
        await expect(screen.getByRole("group", "Surbrillance du poste", { exact: true })).toBeVisible();
        const addMissing = priority.getByRole("button", "Ajouter un repère manquant", { exact: true });
        await expect(addMissing).toBeEnabled();
        // Keep the point in sight when the highlight gives way to the crosshair. Two
        // painted frames on either side also exercise the workspace's ResizeObserver.
        const afterLayout = () => browser.evaluate(async () => {
          await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
          return true;
        });
        await afterLayout();
        const location = await screenPoint(ANNEX_MISSING);
        await addMissing.click();
        await expect(screen.getByTestId("reperes-calque")).toHaveAttribute("data-mode", "add");
        await afterLayout();
        const shown = await screenPoint(ANNEX_MISSING);
        expect(Math.hypot(shown.x - location.x, shown.y - location.y)).toBeLessThan(1);
        await browser.mouse.move(location.x, location.y);
        await browser.mouse.down();
        await browser.mouse.up();
        await expect(grid).toContainText("ajouté par vous");
        await expect(report.getByRole("button", "Vérifier cette page", { exact: true })).toBeEnabled();
        await grid.press("p");
        await screen.getByRole("button", "Enregistrer (2)", { exact: true }).click();
        await expect.poll(async () => (await read(additional.answerId, 7)).marks.some((mark) =>
          mark.origin === "manual" && mark.state === "retained" && distance(mark, ANNEX_MISSING) < 3)).toBe(true);
        await expect(ui.locator('[data-testid="symbol-search-verified-total"]')).toHaveText("Total vérifié du périmètre - 6");
        await app.open(`${detail}&postePlan=${plan.planKey}`);
        await showSavedSearch(screen);
        await annexPages.getByRole("button", /Page 2 - 1 détection/).click();
        await expect(browser).toHaveURL(new RegExp(`[?&]postePlan=${additional.planKey}(?:&|$)`));
        await expect(screen.getByRole("img", `${annex}, page 2`, { exact: true })).toBeVisible();
      }

      await app.open(detail);
      await showSavedSearch(screen);
      await expect(summary).toHaveText("4 u");
      await screen.getByRole("button", "Relancer la recherche", { exact: true }).click();
      await expect(report).toContainText("0 nouveaux repères proposés", { timeout: 60_000 });
      await expect(summary).toHaveText("4 u");
      const saved = await read(plan.answerId, 2);
      const removed = await read(plan.answerId, 2, "&etats=removed");
      expect(saved.summary).toMatchObject({ retained: 4, proposed: 0, removed: digital ? 1 : 3, verifiedPages: 2, quantity: 4 });
      expect(removed.marks.filter(({ reasonCode }) => reasonCode === "not_this_item").map(({ markId }) => markId)).toEqual([falsePositives[0].markId]);
      const restored = saved.marks.find(({ origin }) => origin === "manual");
      expect(restored && distance(restored, MANUAL)).toBeLessThan(3);
      const expectedCount = oracle.length + (annex ? ANNEX_ORACLE.length + 1 : 0);
      const final = await app.screenshot(`symbole-${mode}-verifie`);
      if (annex && older) {
        const previous = await readSearch();
        expect(previous).toMatchObject({ stale: false, verifiedTotal: 6 });
        const old = fixture.plans.find((entry) => entry.name === older)!;
        const showPreviousScope = async (lastTotal: number) => {
          await app.open(detail);
          await showSavedSearch(screen);
          await expect(ui.locator('[data-testid="symbol-search-stale"]')).toBeVisible();
          await expect(ui.locator('[data-testid="symbol-search-verified-total"]')).toHaveCount(0);
          // The eyebrow is set in capitals by CSS: its words are matched whatever their case.
          await expect(ui.locator('[data-testid="reperes-decompte"]')).toContainText(/Quantité de l'ancien périmètre/i);
          await expect(ui.locator('[data-testid="reperes-decompte"]')).toContainText(/Repères vérifiés sur l'ancien périmètre/i);
          await expect(ui.locator('[data-testid="poste-detail-evidence-panel"]')).toContainText("Comptage de l'ancien périmètre");
          const historic = await readSearch();
          expect(historic).toMatchObject({ stale: true, verifiedTotal: null });
          expect(historic.report.plans.find(({ fileId }) => fileId === mainPlan.fileId)?.answerId).toBe(plan.answerId);
          expect((await read(plan.answerId, 2)).summary).toMatchObject({ quantity: lastTotal, revision: saved.revision });
        };
        // Choose fewer sheets of the same B copy, without publishing any replacement answer.
        await querySql(`update public.takeoff_preparations p set draft = jsonb_set(draft, '{sources}', (
          select jsonb_agg(case when source ->> 'document_id' = '${mainPlan.fileId}'
            then jsonb_set(source, '{pages}', '[2]'::jsonb) else source end order by ordinal)
          from jsonb_array_elements(p.draft -> 'sources') with ordinality as s(source, ordinal)
        )), revision = revision + 1, confirmed_snapshot = null, confirmed_at = null, confirmed_by = null
          where project_id = '${fixture.projectId}';`);
        await showPreviousScope(4);
        await screen.getByRole("button", "Relancer la recherche", { exact: true }).click();
        await expect(ui.locator('[data-testid="symbol-search-stale"]')).toHaveCount(0, { timeout: 60_000 });
        await expect(ui.locator('[data-testid="symbol-search-verified-total"]')).toHaveText("Total vérifié du périmètre - 5");
        const narrowed = await readSearch();
        expect(narrowed).toMatchObject({ stale: false, verifiedTotal: 5, added: 0 });
        expect(narrowed.report.plans.find(({ fileId }) => fileId === mainPlan.fileId)?.pages.map(({ page, status }) => [page, status]))
          .toEqual([[2, "vector"], [7, "outside"]]);

        const backend = process.env.NEXT_PUBLIC_SUPABASE_URL;
        if (!backend || !isOwnedLoopback(backend) || !process.env.E2E_ARMY_LOCAL_DB_URL) throw new Error("An owned test stack is required.");
        const storage = createClient(backend, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } }).storage.from("plan-files");
        const filePlan = async (name: string, x: number) => {
          const id = crypto.randomUUID();
          const path = [owner.tenantId, fixture.planSetId, id, name].join("/");
          const bytes = await symbolSearchPdf("vector", [{ ...ANNEX_ORACLE[0], x }]);
          const hash = createHash("sha256").update(bytes).digest("hex");
          expect((await storage.upload(path, bytes, { contentType: "application/pdf" })).error).toBeNull();
          await querySql(`insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count, file_hash)
            values ('${id}', '${owner.tenantId}', '${fixture.planSetId}', '${name}', '${path}', 'application/pdf', ${bytes.length}, 9, '${hash}');`);
          return { id, path, hash };
        };

        // An unresolved revision in the dossier is enough to age the count, before the saved selection changes.
        const preparationRevision = () => querySql(`select revision from public.takeoff_preparations where project_id = '${fixture.projectId}';`);
        const initialPreparation = await preparationRevision();
        const newRevision = await filePlan("P-101-indice-C.pdf", 280);
        try {
          await showPreviousScope(4);
          expect(await preparationRevision()).toEqual(initialPreparation);
          expect((await readSearch()).report.scopeKey).toBe(narrowed.report.scopeKey);
        } finally {
          await querySql(`delete from public.plan_files where id = '${newRevision.id}' and tenant_id = '${owner.tenantId}';`);
          expect((await storage.remove([newRevision.path])).error).toBeNull();
        }
        expect(await readSearch()).toMatchObject({ stale: false, verifiedTotal: 5 });

        // Select a new plan whose pages have yet to be read for this item.
        const unreadName = "Nouveau-zonage-indice-D.pdf";
        const { id: unreadId, path: unreadPath, hash: unreadHash } = await filePlan(unreadName, 290);
        await querySql(`update public.takeoff_preparations p set draft = jsonb_set(draft, '{sources}', (draft -> 'sources') || (
            select jsonb_build_array(source || jsonb_build_object('document_id', '${unreadId}', 'document_name', '${unreadName}',
              'file_path', '${unreadPath}', 'content_hash', '${unreadHash}', 'revision', 'D', 'pages', jsonb_build_array(2, 7)))
            from jsonb_array_elements(p.draft -> 'sources') as s(source)
            where source ->> 'document_id' = '${mainPlan.fileId}'
          )), revision = revision + 1, confirmed_snapshot = null, confirmed_at = null, confirmed_by = null
          where project_id = '${fixture.projectId}';`);
        await showPreviousScope(4);
        await screen.getByRole("button", "Relancer la recherche", { exact: true }).click();
        await expect(report).toContainText(`${unreadName} - indice D - Pages 2, 7 - non traitée`, { timeout: 60_000 });
        await expect(ui.locator('[data-testid="symbol-search-verified-total"]')).toHaveCount(0);
        expect(await readSearch()).toMatchObject({ stale: false, verifiedTotal: null,
          report: { unreadPlans: [{ fileId: unreadId, pages: [2, 7] }], omittedPlans: 0 } });

        // Retain A instead of B over the same pair of answers.
        const decision = JSON.stringify([{ left: { document_id: old.fileId, content_hash: old.digest },
          right: { document_id: mainPlan.fileId, content_hash: mainPlan.digest }, choice: "left" }]);
        await querySql(`update public.takeoff_preparations set draft = jsonb_set(draft, '{plan_revision_decisions}', '${decision}'::jsonb),
          revision = revision + 1, confirmed_snapshot = null, confirmed_at = null, confirmed_by = null
          where project_id = '${fixture.projectId}';`);
        await showPreviousScope(4);
      }
      await recordEvidence(army, `SYMBOLE-${mode}`, {
        plan: name, digest: mainPlan.digest, format: digital ? "PDF vectoriel fictif" : "Scan de test fabriqué, images JPEG, sans couche vectorielle ou texte",
        expected: expectedCount, correctProposals: expectedCount - missing.length - (annex ? 1 : 0),
        missed: missing.length + (annex ? 1 : 0), falsePositives: falsePositives.length + legend.length,
        corrected: saved.summary.quantity! + (annex ? 2 : 0), searchMs: search.report.elapsedMs,
        ...(annex && { changedScope: { pageSelection: "ancien total signalé", newVerifiedTotal: 5, revisionSelection: "ancien total signalé", liveRevision: "ancien total sans modification de la préparation", unreadPlan: "pages 2 et 7 signalées", sameAnswer: true } }),
        coverage: search.report.plans.map(({ planName, revision, pages }) => ({ planName, revision, pages })), final,
      });
    });
  }

  test("SYMBOLE-REVUE confirme le poste après avoir parcouru onze propositions sur deux feuilles", OPTIONS, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "SYMREVUE" });
    const name = "Vannes-installation-indice-D.pdf";
    const pdf = await symbolSearchPdf("vector", [...REVIEW_EQUIPMENT, REVIEW_LEGEND, REVIEW_LOOKALIKE]);
    const fixture = await seedItemSendAffaire(owner, {
      name: `${army.runPrefix}-SYMBOLE-REVUE`, labels: [LABEL],
      plans: [{ name, revision: "D", pdf, measures: { [LABEL]: { quantity: 13, page: 2 } } }],
    });
    const itemId = fixture.items[LABEL];
    const [planFile] = fixture.plans;
    const table = `/dashboard/affaires/${fixture.projectId}/takeoff`;
    const detail = `${table}?poste=${itemId}&plan=${planFile.fileId}&page=2`;
    const api = `/api/affaires/${fixture.projectId}/takeoff`;
    const frame = '[data-testid="poste-detail-plan"]';
    const report = ui.locator('[data-testid="symbol-search-report"]');
    const total = ui.locator('[data-testid="reperes-quantite"]');
    const afterSave = ui.locator('[data-testid="reperes-apres"]');
    const row = (id: string) => ui.locator(`[data-testid="repere-ligne"][data-mark="${id}"]`);

    await app.open(detail);
    // The rectangle is computed on the sheet fitted: the poste's highlight would bring its elements first.
    await setPosteHighlightAside(screen);
    await screen.getByRole("button", "Encadrer le symbole", { exact: true }).click();
    await expect(ui.locator('[data-testid="symbol-search-rectangle"]')).toBeVisible();
    const rectangle = await browser.evaluate(({ frame, size, point }) => {
      const sheet = document.querySelector(`${frame} canvas[role="img"]:not([hidden])`)!.getBoundingClientRect();
      return { x0: sheet.left + sheet.width * (point.x - 16) / size.width, x1: sheet.left + sheet.width * (point.x + 16) / size.width,
        y0: sheet.top + sheet.height * (point.y - 15) / size.height, y1: sheet.top + sheet.height * (point.y + 13) / size.height };
    }, { frame, size: SYMBOL_SHEET, point: REVIEW_EXAMPLE });
    await browser.mouse.move(rectangle.x0, rectangle.y0);
    await browser.mouse.down();
    await browser.mouse.move(rectangle.x1, rectangle.y1);
    await browser.mouse.up();
    const countingExample = screen.getByRole("radio", "Symbole", { exact: true });
    await countingExample.click();
    await screen.getByRole("button", "Rechercher les occurrences", { exact: true }).click();
    await expect(report).toBeVisible({ timeout: 60_000 });
    const readSearch = async () => {
      const response = await apiRequest<Envelope<SymbolSearchResponse>>(browser, "GET", `${api}/count-marks/symbol-search?poste=${itemId}`);
      expect(response.status).toBe(200);
      return response.body.data;
    };
    const search = await readSearch();
    expect(search.added).toBe(11);
    await expect(report).toContainText("11 nouveaux repères proposés");
    const [plan] = search.report.plans;
    expect(plan).toMatchObject({ fileId: planFile.fileId, revision: "D", sha256: planFile.digest });
    const readMarks = async (page: number, states = "") => {
      const response = await apiRequest<Envelope<CountMarksView>>(browser, "GET", `${api}/count-marks?reponse=${plan.answerId}&page=${page}${states}`);
      expect(response.status).toBe(200);
      return response.body.data;
    };
    const sheets = await Promise.all([readMarks(2), readMarks(7)]);
    const proposals = sheets.flatMap(({ page, marks }) => marks.map((mark) => ({ ...mark, page })));
    const locate = (point: Point & { page: number }) => proposals.filter((mark) => mark.page === point.page && distance(mark, point) < 8);
    const equipment = REVIEW_EQUIPMENT.map((point) => {
      const matches = locate(point);
      expect(matches, `position connue : page ${point.page}, ${point.x}, ${point.y}`).toHaveLength(1);
      return matches[0];
    });
    const [lookalike] = locate(REVIEW_LOOKALIKE);
    expect(locate(REVIEW_LOOKALIKE)).toHaveLength(1);
    expect(locate(REVIEW_LEGEND)).toHaveLength(0);
    expect(new Set([...equipment, lookalike].map(({ markId }) => markId)).size).toBe(proposals.length);
    expect(proposals.every(({ state, proposals }) => state === "proposed" && proposals[0]?.method === "symbol_vector")).toBe(true);
    expect(sheets[0].summary.quantity).toBeNull();

    const excerpts = ui.locator('[data-testid="symbol-review-candidate"]');
    await expect(excerpts).toHaveCount(proposals.filter(({ page }) => page === 2).length);
    await expect.poll(async () => (await previewInk(browser, equipment[0].markId)).dark).toBeGreaterThan(10);
    expect((await previewInk(browser, equipment[0].markId)).red).toBe(0);
    await expect.poll(async () => (await previewInk(browser, lookalike.markId)).red).toBeGreaterThan(8);
    const pixels = await previewInk(browser, lookalike.markId);
    await row(lookalike.markId).click();
    await expect(row(lookalike.markId)).toHaveAttribute("aria-selected", "true");
    const alignment = (markId = lookalike.markId, oracle: Point = REVIEW_LOOKALIKE) => browser.evaluate(({ frame, id, point, size }) => {
      // A row chosen brings its mark to the middle of what the member sees: the area no floating panel covers.
      const viewport = document.querySelector(`${frame} [data-workshop-fit-area]`)!.getBoundingClientRect();
      const sheet = document.querySelector(`${frame} canvas[role="img"]:not([hidden])`)!.getBoundingClientRect();
      const outline = document.querySelector(`[data-testid="symbol-review-outline"][data-mark="${id}"]`)?.getBoundingClientRect();
      if (!outline) return { centre: Infinity, drawing: Infinity };
      const x = outline.left + outline.width / 2, y = outline.top + outline.height / 2;
      return { centre: Math.hypot(x - (viewport.left + viewport.width / 2), y - (viewport.top + viewport.height / 2)),
        drawing: Math.hypot((x - sheet.left) / sheet.width * size.width - point.x, (y - sheet.top) / sheet.height * size.height - point.y) };
    }, { frame, id: markId, point: oracle, size: SYMBOL_SHEET });
    await expect.poll(async () => Math.max((await alignment()).centre, (await alignment()).drawing)).toBeLessThan(8);
    const located = await alignment();
    async function checkAlignment(markId: string, point: Point) {
      await expect.poll(async () => {
        const { centre, drawing } = await alignment(markId, point);
        return Math.max(centre, drawing);
      }).toBeLessThan(8);
      return alignment(markId, point);
    }
    const reviewed = await app.screenshot("symbole-revue-sosie-localise");
    await screen.getByRole("button", "Afficher les raccourcis clavier", { exact: true }).click();
    const help = screen.getByRole("dialog", "Raccourcis clavier");
    const reviewHelp = help.getByRole("region", "Métré - revue des symboles");
    await expect(reviewHelp).toContainText("Annuler la dernière décision du brouillon de revue");
    await expect(reviewHelp).toContainText("Retenir le candidat");
    await browser.keyboard.press("Escape");

    const guided = screen.getByRole("region", "Revue guidée des symboles");
    const current = ui.locator('[data-testid="symbol-review-current"]');
    await guided.getByRole("button", "Revoir les candidats", { exact: true }).click();
    const keep = guided.getByRole("button", "Retenir ce candidat", { exact: true });
    const zoomIn = screen.getByRole("button", "Zoom avant", { exact: true });
    await zoomIn.click();
    await expect.poll(async () => (await viewOfPlan(browser)).zoom).toBeGreaterThan(1.2);
    const reviewZoom = (await viewOfPlan(browser)).zoom;
    function knownLocation(id: string) {
      const mark = proposals.find(({ markId }) => markId === id)!;
      return [REVIEW_LOOKALIKE, ...REVIEW_EQUIPMENT].find((point) => point.page === mark.page && distance(mark, point) < 8)!;
    }
    async function decide(id: string) {
      if (id !== lookalike.markId) {
        await keep.press("r");
        return;
      }
      await keep.press("Delete");
      const dialog = screen.getByRole("dialog");
      await dialog.getByRole("radio", "Pas ce poste").click();
      await dialog.getByRole("button", "Retirer le repère", { exact: true }).click();
    }
    const seen = new Set<string>();
    let previousId: string | null = null;
    let undoneRemoval: Awaited<ReturnType<typeof alignment>> | undefined;
    let undoneAcrossSheets: Awaited<ReturnType<typeof alignment>> | undefined;
    let guidedPosition: Awaited<ReturnType<typeof alignment>> | undefined;
    while (seen.size < proposals.length) {
      await expect.poll(async () => {
        const id = await current.getAttribute("data-mark");
        return !!id && !seen.has(id);
      }).toBe(true);
      const id = (await current.getAttribute("data-mark"))!;
      seen.add(id);
      const match = proposals.find(({ markId }) => markId === id)!;
      await expect(screen.getByRole("img", `${name}, page ${match.page}`, { exact: true })).toBeVisible();
      await expect(ui.locator(`[data-testid="symbol-review-outline"][data-mark="${id}"]`)).toBeVisible();
      if (match.page === 7 && !guidedPosition) {
        const point = knownLocation(id);
        guidedPosition = await checkAlignment(id, point);
        await expect.poll(async () => Math.abs((await viewOfPlan(browser)).zoom - reviewZoom)).toBeLessThan(0.02);
        const undoId = previousId!;
        expect(knownLocation(undoId).page).toBe(2);
        await keep.press("Delete");
        const removal = screen.getByRole("dialog");
        const note = removal.getByRole("textbox", /Note/);
        await note.fill("Essai de saisie");
        await note.press("Control+z");
        await expect(current).toHaveAttribute("data-mark", id);
        await removal.getByRole("button", "Annuler", { exact: true }).click();
        await zoomIn.press("Meta+z");
        await expect(screen.getByRole("img", `${name}, page 2`, { exact: true })).toBeVisible();
        await expect(current).toHaveAttribute("data-mark", undoId);
        undoneAcrossSheets = await checkAlignment(undoId, knownLocation(undoId));
        await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent ?? "")).toBe("Retenir ce candidat");
        await decide(undoId);
        await expect(current).toHaveAttribute("data-mark", id);
        await expect.poll(async () => Math.abs((await viewOfPlan(browser)).zoom - reviewZoom)).toBeLessThan(0.02);
        await app.screenshot("symbole-revue-guidee-feuille-suivante");
        await screen.getByRole("button", "Ajuster", { exact: true }).click();
        await expect.poll(async () => Math.abs((await viewOfPlan(browser)).zoom - 1)).toBeLessThan(0.02);
        await expect(current).toHaveAttribute("data-mark", id);
        await expect.poll(async () => {
          const { zoom, x, y } = await viewOfPlan(browser);
          return Math.abs(zoom - 1) < 0.02 && Math.abs(x) < 2 && Math.abs(y) < 2;
        }).toBe(true);
      }
      await decide(id);
      if (id === lookalike.markId) {
        // Removing a sheet's last candidate opens the next sheet, and the shortcut is ignored while it is read.
        await expect.poll(async () => {
          const shown = await current.getAttribute("data-mark");
          return !!shown && shown !== id;
        }).toBe(true);
        await keep.press("Control+z");
        await expect(current).toHaveAttribute("data-mark", id);
        undoneRemoval = await checkAlignment(id, REVIEW_LOOKALIKE);
        await decide(id);
      }
      previousId = id;
    }
    await expect(current).toHaveText("Revue des candidats terminée");
    expect(seen).toEqual(new Set(proposals.map(({ markId }) => markId)));
    expect((await readMarks(2)).summary.retained).toBe(0);
    // Not saved yet: the save bar says what the decisions leave.
    await expect(afterSave).toContainText("après enregistrement : 10 retenus");
    const guidedReview = await app.screenshot("symbole-revue-guidee-terminee");
    for (const page of [2, 7]) {
      await report.getByRole("button", new RegExp(`Page ${page} -`)).click();
      await expect(screen.getByRole("img", `${name}, page ${page}`, { exact: true })).toBeVisible();
      await report.getByRole("button", "Vérifier cette page", { exact: true }).click();
      await screen.getByRole("button", `Enregistrer (${page === 2 ? proposals.length + 1 : 1})`, { exact: true }).click();
      await expect.poll(async () => (await readMarks(page)).summary.pages.find((entry) => entry.page === page)?.state).toBe("verified");
    }
    await expect(total).toHaveText("10 u");
    await guided.getByRole("button", "Quitter la revue guidée", { exact: true }).press("Control+z");
    await expect(current).toHaveText("Revue des candidats terminée");
    await expect(ui.locator('[data-testid="reperes-session"]')).toHaveCount(0);
    await screen.getByRole("button", "Relancer la recherche", { exact: true }).click();
    await expect(report).toContainText("0 nouveaux repères proposés", { timeout: 60_000 });
    await expect(guided.getByRole("button", "Revoir les candidats", { exact: true })).toBeVisible();
    await screen.getByRole("link", "Confirmer le comptage du poste sur ce plan", { exact: true }).click();
    await expect(browser).toHaveURL(new RegExp(`[?&]postePlan=${plan.planKey}(?:&|#|$)`));
    await expect(screen.getByRole("img", `${name}, page 7`, { exact: true })).toBeVisible();
    // The confirmation opens the « Poste sélectionné » panel, at every width (a narrow workspace folds it into a sheet otherwise).
    await expect(screen.getByRole("button", "Poste sélectionné", { exact: true })).toHaveAttribute("aria-expanded", "true");
    await expect(ui.locator('[data-testid="poste-detail-evidence-panel"]')).toBeVisible();
    await screen.getByRole("button", "Retenir le comptage vérifié (10 u)", { exact: true }).click();
    await expect(screen.getByText("Comptage vérifié retenu - 10 u", { exact: true })).toBeVisible();
    const confirmed = await app.screenshot("symbole-revue-quantite-confirmee");
    await app.open(table);
    await expect(ui.locator(`[data-testid="poste-${itemId}"]`)).toContainText("10 u comptage vérifié");
    const posted = await apiRequest<Envelope<{ page: { lines: ItemTableLine[] } }>>(browser, "GET", `${api}/items`);
    expect(posted.status).toBe(200);
    const item = posted.body.data.page.lines.find((line) => line.itemId === itemId);
    expect(item).toMatchObject({ observed: { quantity: 13 }, retained: { quantity: 10, source: "verified_count" } });
    await app.open(detail);
    await showSavedSearch(screen);
    await expect(total).toHaveText("10 u");
    await expect(countingExample).toBeChecked();
    await screen.getByRole("radio", "Retirés (1)", { exact: true }).click();
    const removed = await readMarks(2, "&etats=removed");
    expect(removed.marks.map(({ markId, state }) => [markId, state])).toEqual([[lookalike.markId, "removed"]]);
    // A removed row selects its mark and brings the plan to it (its proposal outlined).
    await screen.getByRole("button", /^Repère retiré 1 - /).click();
    await expect.poll(async () => (await alignment()).drawing).toBeLessThan(8);
    await screen.getByRole("button", "Relancer la recherche", { exact: true }).click();
    await expect(report).toContainText("0 nouveaux repères proposés", { timeout: 60_000 });
    const intentKey = randomUUID();
    const request = { itemId, intentKey, example: search.report.example, exclusions: search.report.exclusions };
    const submit = (body: typeof request) => apiRequest<Envelope<SymbolSearchResponse>>(browser, "POST", `${api}/count-marks/symbol-search`, body);
    const repeated = await submit(request);
    expect(repeated.status).toBe(200);
    expect((await submit({ ...request, example: { ...request.example, isEquipment: undefined } })).status).toBe(409);
    const saved = await readMarks(2);
    expect(saved.summary).toMatchObject({ proposed: 0, retained: 10, removed: 1, verifiedPages: 2, quantity: 10 });
    expect(saved.marks.filter((mark) => distance(mark, REVIEW_EXAMPLE) < 8).map(({ markId }) => markId)).toEqual([equipment[0].markId]);
    await expect(total).toHaveText("10 u");

    await recordEvidence(army, "SYMBOLE-REVUE", { plan: name, revision: plan.revision, digest: planFile.digest,
      expectedEquipment: REVIEW_EQUIPMENT.length, locationOracle: REVIEW_EQUIPMENT, proposed: proposals.length,
      trueEquipmentProposed: equipment.length, falsePositives: proposals.length - equipment.length,
      lookalike: REVIEW_LOOKALIKE, legend: REVIEW_LEGEND, illustrationCounted: false, exampleCountedOnce: true,
      pixels, located, guidedPosition, reviewZoom, undoneRemoval, undoneAcrossSheets, retained: saved.summary.retained, confirmed: item!.retained!.quantity,
      afterRerun: (await readSearch()).added, searchMs: search.report.elapsedMs, sheets: plan.pages, screenshots: [reviewed, guidedReview, confirmed] });
  });
});
