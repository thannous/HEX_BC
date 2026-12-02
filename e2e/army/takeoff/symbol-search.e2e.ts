import { createHash } from "node:crypto";

import { createClient } from "@supabase/supabase-js";

import type { CountMarksView } from "@/lib/takeoff/count-marks-contracts";
import type { SymbolSearchResponse } from "@/lib/takeoff/count-marks-symbol-contracts";
import { apiRequest, recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { isOwnedLoopback } from "../local/owned-business-inputs";
import { describe, expect, nativeTest as test } from "./native-ui";
import { seedItemSendAffaire } from "./poste-send-support";
import {
  ANNEX_ORACLE, EXAMPLE, FALSE_POSITIVE, LEGEND_COPY, MANUAL, OUTSIDE, RASTER_ORACLE, SYMBOL_SHEET, VECTOR_ORACLE,
  symbolSearchPdf,
} from "./symbol-search-support";

const OPTIONS = { session: "army", trace: "off" as const, tags: ["critical", "local"], timeout: 240_000 };
const LABEL = "Vanne d’isolement";
type Envelope<T> = { data: T; error?: { message?: string } };
type Point = { x: number; y: number };

const distance = (mark: Point, point: Point) =>
  Math.hypot(mark.x * SYMBOL_SHEET.width - point.x, mark.y * SYMBOL_SHEET.height - point.y);

describe("Recherche de symboles par exemple", () => {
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
            { name: annex, revision: "B", pdf: await symbolSearchPdf("vector", ANNEX_ORACLE), measures: { [LABEL]: { quantity: 9, page: 2 } } },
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
      const grid = screen.getByRole("grid", "Repères du poste sur la page");
      const summary = ui.locator('[data-testid="reperes-quantite"]');
      await app.open(detail);
      await waitForHydration(browser);
      const frame = '[data-testid="poste-detail-plan"]';
      await expect(screen.getByRole("img", `${name}, page 2`, { exact: true })).toBeVisible();

      async function screenPoint(point: Point) {
        return browser.evaluate(({ frame, point, size }) => {
          const canvas = document.querySelector<HTMLElement>(`${frame} canvas[role="img"]`)!;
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

      await screen.getByRole("button", "Encadrer le symbole", { exact: true }).click();
      await drawRectangle(EXAMPLE);
      await screen.getByRole("button", "Exclure une zone de légende", { exact: true }).click();
      await drawRectangle(LEGEND_COPY);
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
      const marks = initialPages.flatMap(({ page, marks }) => marks.map((mark) => ({ ...mark, page })));
      expect(marks.every((mark) => mark.state === "proposed" && mark.proposals.length === 1)).toBe(true);
      expect(marks.filter((mark) => mark.page === 2 && [EXAMPLE, LEGEND_COPY].some((point) => distance(mark, point) <= 8))).toHaveLength(0);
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
      await markRow(first.markId).click();
      await expect(markRow(first.markId)).toHaveAttribute("aria-selected", "true");
      const alignment = () => browser.evaluate(({ frame, id, point, size }) => {
        const shell = document.querySelector(frame)!.getBoundingClientRect();
        const paper = document.querySelector(`${frame} canvas[role="img"]`)!.getBoundingClientRect();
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
      await screen.getByRole("button", "Ajouter un repère", { exact: true }).click();
      const missingPoint = await screenPoint(MANUAL);
      await browser.mouse.move(missingPoint.x, missingPoint.y);
      await browser.mouse.down();
      await browser.mouse.up();
      if (await marksPanel.getAttribute("aria-expanded") !== "true") await marksPanel.click();
      await expect(grid).toContainText("Ajouté par vous");
      await grid.press("p");
      await screen.getByRole("button", "Enregistrer (5)", { exact: true }).click();
      await expect.poll(async () => (await read(plan.answerId, 2)).summary.verifiedPages).toBe(1);

      async function verifyPage(answerId: string, page: number, count: number) {
        await expect(screen.getByRole("button", "Changer d’exemple", { exact: true })).toBeEnabled();
        const view = await read(answerId, page);
        for (const mark of view.marks) {
          await markRow(mark.markId).click();
          await grid.press("r");
        }
        await grid.press("p");
        await screen.getByRole("button", `Enregistrer (${count + 1})`, { exact: true }).click();
        await expect.poll(async () => (await read(answerId, page)).summary.pages.find((entry) => entry.page === page)?.state).toBe(count ? "verified" : "no_mark_retained");
      }

      const mainPages = ui.locator(`[data-plan="${plan.fileId}"]`);
      await mainPages.getByRole("button", /Page 7 · /).click();
      await expect(screen.getByRole("img", `${name}, page 7`, { exact: true })).toBeVisible();
      await verifyPage(plan.answerId, 7, 1);
      await expect(summary).toHaveText("4 u");

      if (annex && older) {
        const additional = search.report.plans.find((entry) => entry.planName === annex)!;
        const replaced = search.report.plans.find((entry) => entry.planName === older)!;
        expect(replaced.pages.map(({ status }) => status)).toEqual(["revision", "revision"]);
        expect((await read(replaced.answerId, 2)).marks).toHaveLength(0);
        const annexPages = ui.locator(`[data-plan="${additional.fileId}"]`);
        await annexPages.getByRole("button", /Page 2 · 1 détection/).click();
        await expect(screen.getByRole("img", `${annex}, page 2`, { exact: true })).toBeVisible();
        const annexPage = await read(additional.answerId, 2);
        expect(annexPage.marks.map((mark) => distance(mark, ANNEX_ORACLE[0]))[0]).toBeLessThan(8);
        await verifyPage(additional.answerId, 2, 1);
        await annexPages.getByRole("button", /Page 7 · 0 détections/).click();
        await expect(screen.getByRole("img", `${annex}, page 7`, { exact: true })).toBeVisible();
        await verifyPage(additional.answerId, 7, 0);
        await expect(ui.locator('[data-testid="symbol-search-verified-total"]')).toContainText("5");
      }

      await app.open(detail);
      await waitForHydration(browser);
      await expect(summary).toHaveText("4 u");
      await expect(report).toBeVisible();
      await screen.getByRole("button", "Relancer la recherche", { exact: true }).click();
      await expect(report).toContainText("0 nouveaux repères proposés", { timeout: 60_000 });
      await expect(summary).toHaveText("4 u");
      const saved = await read(plan.answerId, 2);
      const removed = await read(plan.answerId, 2, "&etats=removed");
      expect(saved.summary).toMatchObject({ retained: 4, proposed: 0, removed: 1, verifiedPages: 2, quantity: 4 });
      expect(removed.marks.map(({ markId }) => markId)).toEqual([falsePositives[0].markId]);
      const restored = saved.marks.find(({ origin }) => origin === "manual");
      expect(restored && distance(restored, MANUAL)).toBeLessThan(3);
      const expectedCount = oracle.length + (annex ? ANNEX_ORACLE.length : 0);
      const final = await app.screenshot(`symbole-${mode}-verifie`);
      if (annex && older) {
        const previous = await readSearch();
        expect(previous).toMatchObject({ stale: false, verifiedTotal: 5 });
        const old = fixture.plans.find((entry) => entry.name === older)!;
        const showPreviousScope = async (lastTotal: number) => {
          await app.open(detail);
          await waitForHydration(browser);
          await expect(ui.locator('[data-testid="symbol-search-stale"]')).toBeVisible();
          await expect(ui.locator('[data-testid="symbol-search-verified-total"]')).toHaveCount(0);
          await expect(ui.locator('[data-testid="reperes-decompte"]')).toContainText("Quantité de l’ancien périmètre");
          await expect(ui.locator('[data-testid="reperes-etat"]')).toContainText("Repères vérifiés sur l’ancien périmètre");
          await expect(ui.locator('[data-testid="poste-detail-evidence-panel"]')).toContainText("Comptage de l’ancien périmètre");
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
        await expect(ui.locator('[data-testid="symbol-search-verified-total"]')).toHaveText("Total vérifié du périmètre · 4");
        const narrowed = await readSearch();
        expect(narrowed).toMatchObject({ stale: false, verifiedTotal: 4, added: 0 });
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
        expect(await readSearch()).toMatchObject({ stale: false, verifiedTotal: 4 });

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
        await expect(report).toContainText(`${unreadName} · indice D · Pages 2, 7 · non traitée`, { timeout: 60_000 });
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
        expected: expectedCount, correctProposals: expectedCount - missing.length, missed: missing.length, falsePositives: falsePositives.length,
        corrected: saved.summary.quantity! + (annex ? 1 : 0), searchMs: search.report.elapsedMs,
        ...(annex && { changedScope: { pageSelection: "ancien total signalé", newVerifiedTotal: 4, revisionSelection: "ancien total signalé", liveRevision: "ancien total sans modification de la préparation", unreadPlan: "pages 2 et 7 signalées", sameAnswer: true } }),
        coverage: search.report.plans.map(({ planName, revision, pages }) => ({ planName, revision, pages })), final,
      });
    });
  }
});
