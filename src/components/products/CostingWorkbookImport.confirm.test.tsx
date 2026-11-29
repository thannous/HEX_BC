import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as XLSX from "xlsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CostingWorkbookImportReport } from "@/lib/catalogue/costing-workbook-contract";

vi.mock("@/lib/auth/user-context", () => ({
  useOptionalUserContext: () => ({ profile: { id: "20000000-0000-4000-8000-000000000001", tenant_role: "admin" } }),
}));

import { CostingWorkbookImport } from "./CostingWorkbookImport";

/**
 * Failure modes of the confirmation of the costing workbook import and of what follows a confirmation that did
 * not end well, written before the code. The workbook rows are invented; the network is the only stub.
 *  1. The whole import is confirmed without naming the company it was previewed in: after a change of active
 *     company, the workbook of one company is written into the catalogue of another.
 *  2. The answer of the whole import is lost (network, any server failure, unreadable body) after drafts were written: the
 *     preview of before and its button stay, the catalogue and the recent imports are not read again, and nothing
 *     says that the import may have been recorded. Or the screen says so although the server answered that it
 *     wrote nothing (session ended, too many requests, a refusal of the first block, another company).
 *  3. « Importer et valider » stops after a first block of drafts: those drafts stay unvalidated, the retry
 *     validates only the new import, and nothing names the import they belong to.
 *  4. The same when the answer of « Importer et valider » is lost: drafts may exist, unvalidated, and unnamed.
 *  5. « Importer et valider » stops because somebody undoes that import: the screen validates drafts the undo
 *     has not reached yet, or says they wait in an import that no longer holds them.
 */

const TENANT = "10000000-0000-4000-8000-000000000001";
const FIRST_IMPORT = "b0000000-0000-4000-8000-000000000001";
const SECOND_IMPORT = "b0000000-0000-4000-8000-000000000002";
const TUBE_TYPE = "a0000000-0000-4000-8000-000000000001";

const SHEET_ROWS = [
  ["ID", "Caractéristique", "Matériau", "Dimension", "Unité", "PR. FO", "Type FO", "Type_ligne"],
  ["TUBE-20", "Tube", "Inox 304L soudé", "DN20", "ml", 12.5, "I4L", "Art"],
  ["TUBE-25", "Tube", "Inox 304L soudé", "DN25", "ml", 14, "I4L", "Art"],
];

function report(overrides: Partial<CostingWorkbookImportReport> = {}): CostingWorkbookImportReport {
  return {
    confirmed: false, review_tenant_id: TENANT, articles: 2, new_articles: 2,
    proposed_articles: [{ row: 2, without_supply_type: false }, { row: 3, without_supply_type: false }],
    supply_types: [{ id: TUBE_TYPE, code: "tube", name: "Tube" }],
    catalogue_differences: [], already_in_catalogue: 0, without_supply_type: 0, supplier_references_not_imported: 0,
    issues: [], issue_count: 0, sections: 0,
    ...overrides,
  };
}
const confirmed = (overrides: Partial<CostingWorkbookImportReport>): CostingWorkbookImportReport => ({
  ...report(), confirmed: true, review_tenant_id: undefined, proposed_articles: undefined, supply_types: undefined,
  catalogue_differences: undefined, ...overrides,
});

function workbook() {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(SHEET_ROWS), "All_data");
  const bytes = XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  const file = new File([bytes], "tarif-tubes.xlsx");
  Object.defineProperty(file, "arrayBuffer", { value: () => Promise.resolve(bytes) });
  return file;
}

function respond(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}
const success = (data: unknown) => respond(200, { ok: true, data });
const stoppedAfter = (created: CostingWorkbookImportReport) => respond(409, { ok: false, error: {
  code: "COSTING_WORKBOOK_IMPORT_INCOMPLETE", message: STOPPED, details: { report: created },
} });
const STOPPED = "L’import s’est arrêté : 1 brouillons créés sur 2. Relancez l’import du même classeur : il ne crée que les articles qui manquent encore au catalogue.";
const NO_ANSWER = "Le serveur n’a pas répondu. Vérifiez la connexion, puis réessayez.";
const MAYBE_RECORDED = "L’import a peut-être été enregistré malgré tout : « Actualiser l’aperçu » compare à nouveau le classeur au catalogue.";
const NOT_DONE = "L’import n’a pas abouti. Réessayez dans un instant.";
/** The server's refusal of a first block of drafts (a check of the database): nothing was written. */
const FIRST_BLOCK_REFUSED = { code: "BAD_REQUEST", message: "Impossible de créer les articles du classeur." };

const IMPORT = "/api/catalogue/workbook-import";
const BULK = "/api/products/bulk";
type Sent = { url: string; body: Record<string, unknown> };
const sent: Sent[] = [];
/** Answers of the import route, then of the bulk validation, each in the order of the requests. */
let importAnswers: Array<() => Promise<Response>> = [];
let validationAnswers: Array<() => Promise<Response>> = [];

const imports = () => sent.filter(({ url }) => url === IMPORT).map(({ body }) => body);
const validations = () => sent.filter(({ url }) => url === BULK).map(({ body }) => body);

function renderImport() {
  const props = {
    catalogueHref: "/dashboard/products?size=100",
    draftsHref: "/dashboard/products?catalogue_status=draft&size=100",
    onImported: vi.fn(),
    onImportRecorded: vi.fn(),
  };
  render(<CostingWorkbookImport {...props} />);
  return props;
}

const importPage = () => screen.getByRole("region", { name: "Importer des articles depuis Excel" });

async function previewWorkbook(user: ReturnType<typeof userEvent.setup>) {
  await user.upload(screen.getByLabelText("Fichier Excel") as HTMLInputElement, workbook());
  await user.click(await screen.findByRole("button", { name: "Afficher l’aperçu" }));
  await within(importPage()).findByRole("region", { name: "Aperçu de l’import" });
}

async function importAndValidate(user: ReturnType<typeof userEvent.setup>, count: number) {
  const label = `Importer et valider ${count > 1 ? `les ${count} articles affichés` : "l’article affiché"}`;
  await user.click(await within(importPage()).findByRole("button", { name: label }));
  await user.click(await screen.findByRole("button", { name: "Confirmer la validation" }));
}


/** The main import opens its recap: it is sent from the recap's button, which bears the same words. */
async function confirmImport(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole("button", { name }));
  const recap = await screen.findByRole("alertdialog");
  await user.click(within(recap).getByRole("button", { name }));
}
describe("CostingWorkbookImport, confirmation", () => {
  beforeEach(() => {
    sent.length = 0;
    importAnswers = [];
    validationAnswers = [];
    window.localStorage.clear();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input, init) => {
      const url = String(input);
      if (url === `${IMPORT}/suggestions`) {
        return success({
          defaultProvider: "chatgpt_plan",
          providers: {
            chatgpt_plan: { available: false, message: "Forfait indisponible.", models: [], preferences: null },
            personal_api_key: { available: false, message: "Clé indisponible.", models: [], preferences: null },
            decisions: { available: false, message: "Decisions indisponible." },
          },
        });
      }
      sent.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      const next = (url === BULK ? validationAnswers : importAnswers).shift();
      if (!next) throw new Error(`Unexpected request to ${url}.`);
      return next();
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("names the previewed company when it confirms the whole import (1)", async () => {
    const user = userEvent.setup();
    importAnswers = [() => success(report()), () => success(confirmed({ import_batch_id: FIRST_IMPORT }))];
    renderImport();

    await previewWorkbook(user);
    await confirmImport(user, "Importer 2 articles en brouillon");

    expect(await within(importPage()).findByText("Import terminé : 2 brouillons créés.")).toBeInTheDocument();
    expect(imports()).toEqual([
      { rows: SHEET_ROWS, confirm: false, layout: "costing" },
      { rows: SHEET_ROWS, confirm: true, layout: "costing", expected_tenant_id: TENANT, source_name: "tarif-tubes.xlsx" },
    ]);
  });

  it.each([
    ["the session ended", 401, { code: "UNAUTHORIZED", message: "Authentification requise." }, "Authentification requise."],
    ["too many requests were sent", 429, { code: "RATE_LIMITED", message: "Trop de demandes. Réessayez dans un instant." }, "Trop de demandes. Réessayez dans un instant."],
    ["the active company changed", 409, { code: "CONFLICT", message: "L’entreprise active a changé depuis l’aperçu. Actualisez le classeur avant de confirmer." },
      "L’entreprise active a changé depuis l’aperçu. Actualisez le classeur avant de confirmer."],
  ])("does not say the import may be recorded when the server answers that %s (2)", async (_case, status, error, sentence) => {
    const user = userEvent.setup();
    importAnswers = [() => success(report()), () => respond(status, { ok: false, error }), () => success(report())];
    renderImport();

    await previewWorkbook(user);
    await confirmImport(user, "Importer 2 articles en brouillon");

    // The server's sentence alone: it answered, and wrote nothing.
    expect((await within(importPage()).findByRole("alert")).textContent).toBe(sentence);
    // The preview is still computed again before another confirmation.
    expect(screen.queryByRole("button", { name: "Importer 2 articles en brouillon" })).not.toBeInTheDocument();
    await user.click(within(importPage()).getByRole("button", { name: "Actualiser l’aperçu" }));
    expect(await screen.findByRole("button", { name: "Importer 2 articles en brouillon" })).toBeEnabled();
  });

  it("keeps the preview and its button when the server refuses the first block of drafts (2)", async () => {
    const user = userEvent.setup();
    importAnswers = [() => success(report()), () => respond(400, { ok: false, error: FIRST_BLOCK_REFUSED })];
    const props = renderImport();

    await previewWorkbook(user);
    await confirmImport(user, "Importer 2 articles en brouillon");

    // The server answered that it wrote nothing: its sentence alone, and the same file can be imported again.
    expect((await within(importPage()).findByRole("alert")).textContent).toBe(FIRST_BLOCK_REFUSED.message);
    expect(within(importPage()).getByRole("region", { name: "Aperçu de l’import" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Importer 2 articles en brouillon" })).toBeEnabled();
    expect(within(importPage()).queryByText(/peut-être été enregistré/)).not.toBeInTheDocument();
    expect(props.onImported).not.toHaveBeenCalled();
    expect(props.onImportRecorded).not.toHaveBeenCalled();
    expect(imports().map((body) => body.confirm)).toEqual([false, true]);
  });

  it("says nothing of drafts to validate when the server refuses « Importer et valider » before any write (2)", async () => {
    const user = userEvent.setup();
    importAnswers = [() => success(report()), () => respond(400, { ok: false, error: FIRST_BLOCK_REFUSED })];
    renderImport();

    await previewWorkbook(user);
    await importAndValidate(user, 2);

    expect((await within(importPage()).findByRole("alert")).textContent).toBe(FIRST_BLOCK_REFUSED.message);
    expect(within(importPage()).getAllByRole("alert")).toHaveLength(1);
    expect(validations()).toEqual([]);
  });

  it.each([
    ["the network drops", () => Promise.reject(new TypeError("Failed to fetch")), NO_ANSWER],
    ["a gateway answers in place of the server", () => Promise.resolve(new Response("<html>504</html>", { status: 504 })), NOT_DONE],
    ["the server is unavailable behind its gateway", () => respond(503, { ok: false, error: { code: "UNAVAILABLE", message: "Service indisponible." } }),
      "Service indisponible."],
    ["the failure has no readable body", () => Promise.resolve(new Response("Internal Server Error", { status: 500 })), NOT_DONE],
    // The server's own words do not say that nothing was written before the failure.
    ["the server fails in its own words", () => respond(500, { ok: false, error: { code: "INTERNAL_ERROR", message: "Impossible de lire les articles du catalogue." } }),
      "Impossible de lire les articles du catalogue."],
    ["the answer is not a report", () => success({ unexpected: true }), "Réponse inattendue du serveur. Réessayez dans un instant."],
  ])("drops the preview of before and reads the catalogue again when %s on the whole import (2)", async (_case, lost, sentence) => {
    const user = userEvent.setup();
    importAnswers = [
      () => success(report()), lost,
      () => success(report({ new_articles: 0, proposed_articles: [], already_in_catalogue: 2 })),
    ];
    const props = renderImport();

    await previewWorkbook(user);
    await confirmImport(user, "Importer 2 articles en brouillon");

    expect(await within(importPage()).findByRole("alert")).toHaveTextContent(`${sentence} ${MAYBE_RECORDED}`);
    // The drafts may all be written: the count of before is no longer offered, and both lists are read again.
    expect(screen.queryByRole("button", { name: "Importer 2 articles en brouillon" })).not.toBeInTheDocument();
    expect(within(importPage()).queryByRole("region", { name: "Aperçu de l’import" })).not.toBeInTheDocument();
    expect(props.onImported).toHaveBeenCalledTimes(1);
    expect(props.onImportRecorded).toHaveBeenCalledTimes(1);

    await user.click(within(importPage()).getByRole("button", { name: "Actualiser l’aperçu" }));

    expect(await within(importPage()).findByText("Aucun nouvel article en brouillon")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Importer 0 article en brouillon" })).toBeDisabled();
    expect(imports().map((body) => body.confirm)).toEqual([false, true, false]);
  });

  it("validates the drafts created before « Importer et valider » stopped, then those of the retry (3)", async () => {
    const user = userEvent.setup();
    importAnswers = [
      () => success(report()),
      () => stoppedAfter(confirmed({ new_articles: 1, import_batch_id: FIRST_IMPORT })),
      () => success(report({ new_articles: 1, proposed_articles: [{ row: 3, without_supply_type: false }], already_in_catalogue: 1 })),
      () => success(confirmed({ new_articles: 1, already_in_catalogue: 1, import_batch_id: SECOND_IMPORT })),
      () => success(report({ new_articles: 0, proposed_articles: [], already_in_catalogue: 2 })),
    ];
    validationAnswers = [
      () => success({ action: "validate", validated: 1, incomplete: 0, skipped: 0 }),
      () => success({ action: "validate", validated: 1, incomplete: 0, skipped: 0 }),
    ];
    renderImport();

    await previewWorkbook(user);
    await importAndValidate(user, 2);

    const firstAttempt = "Brouillons créés avant l’arrêt : 1 brouillon validé. 0 brouillons incomplets à compléter. 0 articles ignorés.";
    expect(await within(importPage()).findByText(firstAttempt)).toBeInTheDocument();
    expect(within(importPage()).getByText(STOPPED)).toBeInTheDocument();
    expect(validations()).toEqual([{ action: "validate", import_batch_id: FIRST_IMPORT }]);

    await user.click(within(importPage()).getByRole("button", { name: "Actualiser l’aperçu" }));
    await importAndValidate(user, 1);

    expect(await within(importPage()).findByText("Import terminé : 1 brouillon créé.")).toBeInTheDocument();
    await waitFor(() => expect(validations()).toEqual([
      { action: "validate", import_batch_id: FIRST_IMPORT }, { action: "validate", import_batch_id: SECOND_IMPORT },
    ]));
    // What became of the first attempt stays said next to the result of the second.
    expect(within(importPage()).getByText(firstAttempt)).toBeInTheDocument();
    expect(imports().filter((body) => body.confirm).map((body) => [body.selected_rows, body.expected_tenant_id]))
      .toEqual([[[2, 3], TENANT], [[3], TENANT]]);
  });

  it.each([
    ["a draft is incomplete", () => success({ action: "validate", validated: 0, incomplete: 1, skipped: 0 }),
      /^Brouillons créés avant l’arrêt : 0 brouillons validés\. 1 brouillon incomplet à compléter\. 0 articles ignorés\. Ils sont dans l’import « tarif-tubes\.xlsx » lancé à \d{2}:\d{2} : validez-les depuis les imports récents\.$/],
    ["the validation is refused", () => respond(500, { ok: false, error: { code: "INTERNAL_ERROR", message: "Impossible de valider ces articles." } }),
      /^Brouillons créés avant l’arrêt : Impossible de valider ces articles\. Ils sont dans l’import « tarif-tubes\.xlsx » lancé à \d{2}:\d{2} : validez-les depuis les imports récents\.$/],
  ])("names the import whose drafts stay to validate when %s, and keeps naming it after the retry (3)", async (_case, validation, named) => {
    const user = userEvent.setup();
    importAnswers = [
      () => success(report()),
      () => stoppedAfter(confirmed({ new_articles: 1, import_batch_id: FIRST_IMPORT })),
      () => success(report({ new_articles: 1, proposed_articles: [{ row: 3, without_supply_type: false }], already_in_catalogue: 1 })),
    ];
    validationAnswers = [validation];
    renderImport();

    await previewWorkbook(user);
    await importAndValidate(user, 2);

    expect(await within(importPage()).findByText(named)).toBeInTheDocument();

    await user.click(within(importPage()).getByRole("button", { name: "Actualiser l’aperçu" }));
    await within(importPage()).findByRole("button", { name: "Importer et valider l’article affiché" });
    expect(within(importPage()).getByText(named)).toBeInTheDocument();
  });

  it("says that the import is being undone, without validating, when the validation is refused for that reason (5)", async () => {
    const user = userEvent.setup();
    importAnswers = [() => success(report()), () => stoppedAfter(confirmed({ new_articles: 1, import_batch_id: FIRST_IMPORT }))];
    validationAnswers = [() => respond(409, { ok: false, error: {
      code: "CATALOGUE_IMPORT_UNDO_IN_PROGRESS",
      message: "Cet import est en cours d’annulation : ses brouillons ne peuvent pas être validés tant qu’elle n’est pas terminée.",
    } })];
    renderImport();

    await previewWorkbook(user);
    await importAndValidate(user, 2);

    expect(await within(importPage()).findByText(
      /^Les brouillons créés avant l’arrêt ne sont pas validés : l’import « tarif-tubes\.xlsx » lancé à \d{2}:\d{2} est en cours d’annulation\.$/,
    )).toBeInTheDocument();
    expect(validations()).toEqual([{ action: "validate", import_batch_id: FIRST_IMPORT }]);
  });

  it("does not send to the recent imports for drafts an undo already removed (5)", async () => {
    const user = userEvent.setup();
    importAnswers = [() => success(report()), () => stoppedAfter(confirmed({ new_articles: 1, import_batch_id: FIRST_IMPORT }))];
    validationAnswers = [() => success({ action: "validate", validated: 0, incomplete: 0, skipped: 0 })];
    renderImport();

    await previewWorkbook(user);
    await importAndValidate(user, 2);

    expect(await within(importPage()).findByText(
      "Brouillons créés avant l’arrêt : 0 brouillons validés. 0 brouillons incomplets à compléter. 0 articles ignorés. "
      + "Les brouillons qui manquent au compte ont été annulés ou validés entre-temps.",
    )).toBeInTheDocument();
  });

  it("sends only the incomplete drafts to the recent imports when others were removed during the validation (5)", async () => {
    const user = userEvent.setup();
    importAnswers = [() => success(report()), () => stoppedAfter(confirmed({ new_articles: 2, import_batch_id: FIRST_IMPORT }))];
    validationAnswers = [() => success({ action: "validate", validated: 0, incomplete: 1, skipped: 1 })];
    renderImport();

    await previewWorkbook(user);
    await importAndValidate(user, 2);

    expect(await within(importPage()).findByText(new RegExp(
      "^Brouillons créés avant l’arrêt : 0 brouillons validés\\. 1 brouillon incomplet à compléter\\. 1 article ignoré\\. "
      + "Ils sont dans l’import « tarif-tubes\\.xlsx » lancé à \\d{2}:\\d{2} : validez-les depuis les imports récents\\. "
      + "Les brouillons qui manquent au compte ont été annulés ou validés entre-temps\\.$",
    ))).toBeInTheDocument();
  });

  it("does not send to the recent imports when every draft left was removed during the validation (5)", async () => {
    const user = userEvent.setup();
    importAnswers = [() => success(report()), () => stoppedAfter(confirmed({ new_articles: 2, import_batch_id: FIRST_IMPORT }))];
    validationAnswers = [() => success({ action: "validate", validated: 1, incomplete: 0, skipped: 1 })];
    renderImport();

    await previewWorkbook(user);
    await importAndValidate(user, 2);

    expect(await within(importPage()).findByText(
      "Brouillons créés avant l’arrêt : 1 brouillon validé. 0 brouillons incomplets à compléter. 1 article ignoré. "
      + "Les brouillons qui manquent au compte ont été annulés ou validés entre-temps.",
    )).toBeInTheDocument();
    expect(within(importPage()).queryByText(/validez-les depuis les imports récents/)).not.toBeInTheDocument();
  });

  it("says that the undo has the rest when it starts between two blocks of the validation (5)", async () => {
    const user = userEvent.setup();
    importAnswers = [() => success(report()), () => stoppedAfter(confirmed({ new_articles: 2, import_batch_id: FIRST_IMPORT }))];
    validationAnswers = [() => respond(409, { ok: false, error: {
      code: "CATALOGUE_BULK_INCOMPLETE",
      message: "1 brouillon validé. 0 brouillons incomplets à compléter. 0 articles ignorés. Cet import est en cours d’annulation. Actualisez la liste avant de réessayer.",
      details: { committed: { action: "validate", validated: 1, incomplete: 0, skipped: 0 }, cause: "CATALOGUE_IMPORT_UNDO_IN_PROGRESS" },
    } })];
    renderImport();

    await previewWorkbook(user);
    await importAndValidate(user, 2);

    expect(await within(importPage()).findByText(new RegExp(
      "^Brouillons créés avant l’arrêt : 1 brouillon validé\\. 0 brouillons incomplets à compléter\\. 0 articles ignorés\\. "
      + "Les autres ne sont pas validés : l’import « tarif-tubes\\.xlsx » lancé à \\d{2}:\\d{2} est en cours d’annulation\\.$",
    ))).toBeInTheDocument();
    expect(within(importPage()).queryByText(/validez-les depuis les imports récents/)).not.toBeInTheDocument();
  });

  it("names the import that may hold unvalidated drafts when the answer of « Importer et valider » is lost (4)", async () => {
    const user = userEvent.setup();
    importAnswers = [
      () => success(report()),
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => success(report({ new_articles: 0, proposed_articles: [], already_in_catalogue: 2 })),
    ];
    const props = renderImport();

    await previewWorkbook(user);
    await importAndValidate(user, 2);

    const named = /^Si des brouillons ont été créés, ils ne sont pas validés : retrouvez-les dans l’import « tarif-tubes\.xlsx » lancé à \d{2}:\d{2}, à valider depuis les imports récents\.$/;
    expect(await within(importPage()).findByText(named)).toBeInTheDocument();
    expect(within(importPage()).getByText(`${NO_ANSWER} ${MAYBE_RECORDED}`)).toBeInTheDocument();
    expect(validations()).toEqual([]);
    expect(props.onImportRecorded).toHaveBeenCalledTimes(1);

    await user.click(within(importPage()).getByRole("button", { name: "Actualiser l’aperçu" }));
    expect(await within(importPage()).findByText("Aucun nouvel article en brouillon")).toBeInTheDocument();
    expect(within(importPage()).getByText(named)).toBeInTheDocument();
  });
});
