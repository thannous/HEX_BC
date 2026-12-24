import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as XLSX from "xlsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CostingWorkbookImportReport,
  CostingWorkbookSupplierReferenceReport,
} from "@/lib/catalogue/costing-workbook-contract";

import { CostingWorkbookImport } from "./CostingWorkbookImport";
import { previewAnswered } from "./costing-workbook/preview-answered.test-utils";

/**
 * Failure modes of the proposals of the import screen (TI-711), written before the code. A proposal comes from
 * the rules, or from the AI source the office chose (its ChatGPT plan, its API key, the Decisions API); the
 * network is the only stub, and every name is invented.
 *  1. Loading the sources starts inference, selects an unavailable source or sends different settings from those shown.
 *  2. A proposal is applied by itself: nothing may change before the office retains it. « Retenir les
 *     propositions » retains one the model is not sure of.
 *  3. What the provider says of its answer (partial, unavailable, failed) is not shown.
 *  4. A proposal retained does not reach what it is about: the supplier's name, the column's header, the rows of
 *     a type of article, the row of a duplicate, the cells of a doubtful code.
 *  5. The search for duplicates sends more than the contract's 100 lines at once, or loses its result when the
 *     preview is computed again.
 */

const HEADERS = ["ID", "Caractéristique", "Matériau", "Unité", "PR FO", "Type FO", "F1_nom", "F1_ref", "Type_ligne"];
const SHEET_ROWS = [
  HEADERS,
  ["TUBE-20", "Tube", "Inox 304L soudé", "ml", 12.5, "I4L", "Pt.P", "Réf interne", "Art"],
  ["COQ-25", "Coquille porteuse", "Kooltherm", "ml", 4, "CAL", "pt.p", "P-25", "Art"],
];
const TUBE_TYPE = "a0000000-0000-4000-8000-000000000001";
const SUPPORT_TYPE = "a0000000-0000-4000-8000-000000000002";
const CATALOGUE_TUBE = "90000000-0000-4000-8000-000000000007";

const articleReport = (): CostingWorkbookImportReport => ({
  confirmed: false, articles: 2, new_articles: 2,
  proposed_articles: [{ row: 2, without_supply_type: false }, { row: 3, without_supply_type: true }],
  supply_types: [{ id: SUPPORT_TYPE, code: "support", name: "Support" }, { id: TUBE_TYPE, code: "tube", name: "Tube" }],
  catalogue_differences: [], already_in_catalogue: 0, without_supply_type: 1, supplier_references_not_imported: 2,
  issues: [], issue_count: 0, sections: 0,
});

function supplierReport(overrides: Partial<CostingWorkbookSupplierReferenceReport> = {}): CostingWorkbookSupplierReferenceReport {
  return {
    confirmed: false, to_import: 0, imported: 0, already_registered: 0, duplicates: 0, preview_token: "a".repeat(64), proposed: [],
    for_decision: [{ row: 2, slot: 1, reason: "supplier_not_found" }, { row: 3, slot: 1, reason: "supplier_not_found" }],
    ...overrides,
  };
}

function workbook(rows: unknown[][] = SHEET_ROWS, sheetName = "All_data") {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheetName);
  const bytes = XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  const file = new File([bytes], "bible-chiffrage.xlsx");
  Object.defineProperty(file, "arrayBuffer", { value: () => Promise.resolve(bytes) });
  return file;
}

function respond(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}
const ok = (data: unknown, status = 200) => respond(status, { ok: true, data });

type Body = Record<string, unknown> & { rows?: unknown[][] };
type Sent = { url: string; method: string; body: Body | null };
const sent: Sent[] = [];
const SUGGESTIONS = "/api/catalogue/workbook-import/suggestions";
const UNAVAILABLE_SOURCES = {
  chatgpt_plan: { available: false, message: "Connectez votre forfait ChatGPT dans Mon profil.", models: [], preferences: null },
  personal_api_key: { available: false, message: "Configurez votre clé API OpenAI dans Mon profil.", models: [], preferences: null },
  decisions: { available: true, message: "Decisions configuré : consommation API distincte du forfait ChatGPT." },
};
const PERSONAL_SOURCES = {
  ...UNAVAILABLE_SOURCES,
  chatgpt_plan: {
    available: true, message: "Connexion ChatGPT configurée.",
    models: [
      { id: "plan-a", name: "Forfait A", reasoningEfforts: ["high"], defaultReasoningEffort: "high" },
      { id: "plan-b", name: "Forfait B", reasoningEfforts: ["low", "medium"], defaultReasoningEffort: "medium" },
    ],
    preferences: { model: "plan-a", reasoningEffort: "high" },
  },
  personal_api_key: {
    available: true, message: "Clé API OpenAI : 5,00 € (5,41 $ US) au plus par demande.",
    models: [{ id: "key-a", name: "Clé A", reasoningEfforts: ["low", "high"], defaultReasoningEffort: "high" }],
    preferences: { model: "key-a", reasoningEffort: "low" },
  },
};
const answers = {
  articles: () => ok(articleReport()),
  suppliers: () => ok(supplierReport()),
  sources: () => ok({ defaultProvider: "chatgpt_plan", providers: UNAVAILABLE_SOURCES }),
  /** What the suggestions route answers to a task, from its request. */
  suggest: (body: Body): unknown => ({ task: body.task, provider: body.provider ?? null, model: null, status: "deterministic", message: "", items: [] }),
};
const fetchMock = vi.fn<typeof fetch>((input, init) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) as Body : null;
  sent.push({ url, method, body });
  if (url === SUGGESTIONS) {
    return method === "GET"
      ? answers.sources()
      : ok(answers.suggest(body!));
  }
  if (url.startsWith("/api/catalogue/supplier-aliases")) {
    return method === "GET" ? ok({ items: [] }) : ok({ item: { id: "alias-1", ...body, supplier_name: "Point P Matériaux", created_at: "2026-11-25T10:00:00.000Z" } }, 201);
  }
  if (url === "/api/suppliers?scope=active") return ok({ items: [{ id: "s1", name: "Point P Matériaux" }] });
  return url.endsWith("/supplier-references") ? answers.suppliers() : answers.articles();
});

const posted = (path: string) => sent.filter((call) => call.url === path && call.method === "POST");
const previews = () => posted("/api/catalogue/workbook-import");
const supplierPreviews = () => posted("/api/catalogue/workbook-import/supplier-references");
const suggestions = () => posted(SUGGESTIONS).map((call) => call.body!);

async function showWorkbookPreview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Afficher l’aperçu" }));
}

async function openImport(user: ReturnType<typeof userEvent.setup>, file = workbook()) {
  render(<CostingWorkbookImport catalogueHref="/dashboard/products" draftsHref="/dashboard/products?catalogue_status=draft" onImported={vi.fn()} />);
  await user.upload(screen.getByLabelText("Fichier Excel"), file);
  await showWorkbookPreview(user);
  await screen.findByRole("table", { name: "Articles proposés en brouillon" });
}

async function chooseDecisions(user: ReturnType<typeof userEvent.setup>) {
  await toggleAiSettings(user);
  await user.selectOptions(await unlockedSource(), "API Decisions");
  await toggleAiSettings(user);
}

/** The source of the proposals, once no request holds it: it is locked while one runs. */
async function unlockedSource() {
  const source = await screen.findByLabelText("Propositions");
  await waitFor(() => expect(source).toBeEnabled());
  return source;
}

async function toggleAiSettings(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Réglages IA" }));
}

async function openSupplierReferences(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("tab", { name: "Références fournisseur" }));
  await waitFor(() => expect(supplierPreviews()).toHaveLength(1));
  await previewAnswered();
}

describe("CostingWorkbookImport, proposals", () => {
  beforeEach(() => {
    // No saved display of the preview: each workbook opens the columns dialog first.
    window.localStorage.clear();
    sent.length = 0;
    answers.articles = () => ok(articleReport());
    answers.suppliers = () => ok(supplierReport());
    answers.sources = () => ok({ defaultProvider: "chatgpt_plan", providers: UNAVAILABLE_SOURCES });
    answers.suggest = (body) => ({ task: body.task, provider: body.provider ?? null, model: null, status: "deterministic", message: "", items: [] });
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts with rules and explains why the profile default is unavailable, even when Decisions is available (1)", async () => {
    const user = userEvent.setup();
    await openImport(user);
    await toggleAiSettings(user);
    const select = await screen.findByLabelText("Propositions");
    expect(sent.filter((call) => call.url === SUGGESTIONS).map((call) => call.method)).toEqual(["GET"]);
    expect(select).toHaveValue("");
    expect(select).toHaveAccessibleDescription("Source par défaut indisponible : Connectez votre forfait ChatGPT dans Mon profil.");
    expect(within(select).getByRole("option", { name: "Forfait ChatGPT (indisponible)" })).toBeDisabled();
    expect(within(select).getByRole("option", { name: "Clé API OpenAI (indisponible)" })).toBeDisabled();
    await user.selectOptions(select, "API Decisions");
    expect(screen.getByText("Decisions configuré : consommation API distincte du forfait ChatGPT.")).toBeVisible();
    expect(screen.queryByLabelText("Modèle")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Effort de raisonnement")).not.toBeInTheDocument();
  });

  it.each([
    ["chatgpt_plan", "plan-a", "high", ["Forfait A", "Forfait B"]],
    ["personal_api_key", "key-a", "low", ["Clé A"]],
  ] as const)("prefills the profile source %s and its own model and effort", async (defaultProvider, model, effort, labels) => {
    answers.sources = () => ok({ defaultProvider, providers: PERSONAL_SOURCES });
    const user = userEvent.setup();
    await openImport(user);
    await toggleAiSettings(user);

    expect(await screen.findByLabelText("Propositions")).toHaveValue(defaultProvider);
    const modelSelect = screen.getByLabelText("Modèle");
    expect(modelSelect).toHaveValue(model);
    expect(within(modelSelect).getAllByRole("option").map((option) => option.textContent)).toEqual(labels);
    expect(screen.getByLabelText("Effort de raisonnement")).toHaveValue(effort);
    if (defaultProvider === "personal_api_key") expect(screen.getByText(/5,00 € \(5,41 \$ US\) au plus par demande/)).toBeVisible();
    expect(suggestions()).toHaveLength(0);
  });

  it("uses rules for an unreadable profile even with a connected plan", async () => {
    const user = userEvent.setup();
    answers.sources = () => ok({ defaultProvider: null, providers: { ...UNAVAILABLE_SOURCES, chatgpt_plan: PERSONAL_SOURCES.chatgpt_plan } });
    await openImport(user);

    await toggleAiSettings(user);
    const source = await screen.findByLabelText("Propositions");
    expect(source).toHaveValue("");
    expect(source).toHaveAccessibleDescription("Les préférences de Mon profil n’ont pas pu être lues.");
    expect(within(source).getByRole("option", { name: "Forfait ChatGPT" })).toBeEnabled();
    await toggleAiSettings(user);
    await user.click(screen.getByRole("button", { name: "Doublons possibles" }));
    await user.click(screen.getByRole("button", { name: "Chercher les doublons" }));
    await waitFor(() => expect(suggestions()).toHaveLength(1));
    expect(suggestions()[0]).not.toHaveProperty("provider");
  });

  it("uses rules for other proposals when a refresh of the selected personal API key fails", async () => {
    const user = userEvent.setup();
    answers.sources = () => ok({ defaultProvider: "chatgpt_plan", providers: PERSONAL_SOURCES });
    await openImport(user);
    await toggleAiSettings(user);
    await user.selectOptions(await screen.findByLabelText("Propositions"), "personal_api_key");
    expect(screen.getByLabelText("Modèle")).toHaveValue("key-a");

    answers.sources = () => respond(503, {});
    await user.click(screen.getByRole("button", { name: "Actualiser les sources d’IA" }));
    await screen.findByText(/Les sources d’IA n’ont pas pu être lues/);
    await toggleAiSettings(user);
    await user.click(screen.getByRole("button", { name: "Doublons possibles" }));
    await user.click(screen.getByRole("button", { name: "Chercher les doublons" }));
    await waitFor(() => expect(suggestions()).toHaveLength(1));
    expect(suggestions()[0]).not.toHaveProperty("provider");
  });

  it("resets an unsupported effort to the new model default and sends it only with the suggestion", async () => {
    const user = userEvent.setup();
    answers.sources = () => ok({ defaultProvider: "chatgpt_plan", providers: PERSONAL_SOURCES });
    await openImport(user);
    await toggleAiSettings(user);
    await user.selectOptions(await screen.findByLabelText("Modèle"), "plan-b");
    const effort = screen.getByLabelText("Effort de raisonnement");
    expect(effort).toHaveValue("medium");
    expect(within(effort).queryByRole("option", { name: "Élevé" })).not.toBeInTheDocument();
    await toggleAiSettings(user);
    await user.click(screen.getByRole("button", { name: "Doublons possibles" }));
    await user.click(screen.getByRole("button", { name: /chercher les doublons.*avec l’IA/i }));
    await waitFor(() => expect(suggestions()).toEqual([expect.objectContaining({
      task: "articles", provider: "chatgpt_plan", model: "plan-b", reasoning_effort: "medium",
    })]));
    expect(sent.filter((call) => /profile|profil|ai-access/.test(call.url))).toEqual([]);
    await toggleAiSettings(user);
    await user.selectOptions(await unlockedSource(), "");
    expect(screen.queryByLabelText("Modèle")).not.toBeInTheDocument();
  });

  it("proposes a supplier by the rules, then by the source chosen, and applies nothing by itself (1, 2, 3, 4)", async () => {
    const user = userEvent.setup();
    const candidates = [{ supplier_id: "s1", label: "Point P Matériaux", score: 0.75 }];
    answers.suggest = (body) => ({
      task: "suppliers", provider: body.provider ?? null, model: body.provider ? "gpt-6-luna" : null,
      status: body.provider ? "partial" : "deterministic",
      message: body.provider ? "Classement partiel : les réponses manquantes restent à revoir." : "",
      items: [{ name: "Pt.P", candidates, suggestion: body.provider ? { supplier_id: "s1", confidence: 0.55, source: "ai" } : null }],
    });
    await openImport(user);
    await openSupplierReferences(user);
    await user.click(await screen.findByRole("button", { name: "Fournisseur actif introuvable" }));

    // The rules alone: no source is named, and an undecided name gets no proposal.
    await user.click(screen.getByRole("button", { name: "Proposer des fournisseurs" }));
    await waitFor(() => expect(suggestions()).toEqual([{ task: "suppliers", names: ["Pt.P"] }]));
    expect(screen.queryByText(/^Proposition :/)).not.toBeInTheDocument();

    await chooseDecisions(user);
    await user.click(screen.getByRole("button", { name: "Proposer des fournisseurs avec l’IA" }));
    await waitFor(() => expect(suggestions()).toHaveLength(2));
    expect(suggestions()[1]).toEqual({ task: "suppliers", provider: "decisions", names: ["Pt.P"] });
    expect(await screen.findByText("Proposition : Point P Matériaux (IA, confiance 55 %)")).toBeVisible();
    expect(screen.getByText("Classement partiel : les réponses manquantes restent à revoir.")).toBeVisible();
    // Nothing is written: the office retains it, and a proposal the model is not sure of is not retained in bulk.
    expect(posted("/api/catalogue/supplier-aliases")).toEqual([]);
    expect(screen.queryByRole("button", { name: /^Retenir \d+ proposition/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retenir Point P Matériaux pour Pt.P" }));
    await waitFor(() => expect(posted("/api/catalogue/supplier-aliases").map((call) => call.body)).toEqual([{ supplier_id: "s1", alias: "Pt.P" }]));
    await waitFor(() => expect(supplierPreviews()).toHaveLength(2));
  });

  it("retains together the proposals the rules found (2, 4)", async () => {
    const user = userEvent.setup();
    answers.suggest = () => ({
      task: "suppliers", provider: null, model: null, status: "deterministic", message: "",
      items: [{ name: "Pt.P", candidates: [{ supplier_id: "s1", label: "Point P Matériaux", score: 1 }], suggestion: { supplier_id: "s1", confidence: 1, source: "match" } }],
    });
    await openImport(user);
    await openSupplierReferences(user);
    await user.click(await screen.findByRole("button", { name: "Fournisseur actif introuvable" }));
    await user.click(screen.getByRole("button", { name: "Proposer des fournisseurs" }));
    expect(await screen.findByText("Proposition : Point P Matériaux (même nom)")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Retenir 1 proposition" }));
    await waitFor(() => expect(posted("/api/catalogue/supplier-aliases")).toHaveLength(1));
    await waitFor(() => expect(supplierPreviews()).toHaveLength(2));
  });

  it("points a missing column to the header proposed, once the office uses it (2, 4)", async () => {
    const user = userEvent.setup();
    answers.suggest = () => ({
      task: "columns", provider: null, model: null, status: "deterministic", message: "",
      items: [{ column: "PR. FO", suggestion: { index: 4, confidence: 1, source: "match" } }],
    });
    await openImport(user);
    await user.click(screen.getByRole("button", { name: "Colonnes du classeur" }));
    await user.click(screen.getByRole("button", { name: "Proposer les colonnes" }));

    await waitFor(() => expect(suggestions()).toHaveLength(1));
    expect(suggestions()[0]).toMatchObject({ task: "columns", headers: [{ index: 4, text: "PR FO", samples: ["12.5", "4"] }] });
    expect(suggestions()[0].missing).toContain("PR. FO");
    expect(await screen.findByText("Proposition : E · PR FO")).toBeVisible();
    expect(previews()).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Lire PR FO comme PR. FO" }));
    await waitFor(() => expect(previews()).toHaveLength(2));
    expect(previews()[1].body?.rows?.[0]?.[4]).toBe("PR. FO");
  });

  it("gives the drafts of a type of article the supply type retained (2, 4)", async () => {
    const user = userEvent.setup();
    answers.suggest = (body) => ({
      task: "supply_types", provider: null, model: null, status: "deterministic", message: "",
      items: (body.groups as Array<{ key: string }>).map(({ key }) => ({ key, suggestion: { supply_type_id: SUPPORT_TYPE, confidence: null, source: "catalogue" } })),
    });
    await openImport(user);
    await user.click(screen.getByRole("button", { name: "Familles" }));
    const groups = within(screen.getByRole("table", { name: "Brouillons à classer par type" }));
    expect(groups.getByLabelText("Coquille porteuse")).toHaveDisplayValue("Famille du code du classeur");

    await user.click(screen.getByRole("button", { name: "Proposer des familles" }));
    await waitFor(() => expect(suggestions()).toEqual([{
      task: "supply_types",
      groups: [{ key: "0", family_code: "CAL", product_type: "Coquille porteuse", material: "Kooltherm", samples: ["Coquille porteuse — Kooltherm"], count: 1 }],
    }]));
    expect(await groups.findByText("Support, comme les articles validés de ce type")).toBeVisible();
    expect(previews()).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Retenir 1 proposition" }));
    await waitFor(() => expect(previews()).toHaveLength(2));
    expect(previews()[1].body).toMatchObject({ confirm: false, supply_type_rows: [{ row: 3, supply_type_id: SUPPORT_TYPE }] });
    // The view stays in place while the preview is computed again: the office keeps its list.
    expect(await groups.findByLabelText("Coquille porteuse")).toHaveDisplayValue("Support");
  });

  it("finds the drafts the catalogue may already hold, and writes the catalogue's reference when the office says so (2, 4, 5)", async () => {
    const user = userEvent.setup();
    answers.suggest = (body) => ({
      task: "articles", provider: null, model: null, status: "deterministic", message: "",
      items: (body.lines as Array<{ key: string }>).map(({ key }) => ({
        key,
        candidates: key === "2" ? [{
          product_id: CATALOGUE_TUBE, reference: "CAT-TUBE-20", designation: "Tube inox 304L DN20", score: 82,
          reasons: ["même type d’article", "même matière"], warnings: ["unité différente"],
        }] : [],
        suggestion: null,
      })),
    });
    await openImport(user);
    await user.click(screen.getByRole("button", { name: "Doublons possibles" }));
    await user.click(screen.getByRole("button", { name: "Chercher les doublons" }));

    expect(await screen.findByRole("heading", { name: "1 brouillon ressemble à un article du catalogue" })).toBeVisible();
    expect(suggestions()).toHaveLength(1);
    expect((suggestions()[0].lines as Array<{ key: string; reference: string }>).map(({ key, reference }) => [key, reference]))
      .toEqual([["2", "TUBE-20"], ["3", "COQ-25"]]);
    const duplicates = within(screen.getByRole("list", { name: "Doublons possibles" }));
    expect(duplicates.getByText("même type d’article · même matière")).toBeVisible();
    expect(duplicates.getByText("unité différente")).toBeVisible();
    expect(previews()).toHaveLength(1);

    await user.click(duplicates.getByRole("button", { name: "Ne pas créer TUBE-20 : c’est CAT-TUBE-20" }));
    await waitFor(() => expect(previews()).toHaveLength(2));
    expect(previews()[1].body?.rows?.[1]?.[0]).toBe("CAT-TUBE-20");
    // One search serves the whole review: it is not asked again after a correction.
    expect(suggestions()).toHaveLength(1);
  });

  it("aborts a duplicate search on workbook replacement and discards the late answer", async () => {
    const user = userEvent.setup();
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input, init) => {
      if (String(input) === SUGGESTIONS && init?.method === "POST") {
        signal = init.signal;
        return pending;
      }
      return fetchMock(input, init);
    }));
    await openImport(user);
    await user.click(screen.getByRole("button", { name: "Doublons possibles" }));
    await user.click(screen.getByRole("button", { name: "Chercher les doublons" }));
    await user.click(screen.getByRole("button", { name: "Changer de fichier Excel" }));
    await user.upload(screen.getByLabelText("Fichier Excel"), workbook([HEADERS, ["AUTRE-20", ...SHEET_ROWS[1].slice(1)], SHEET_ROWS[2]]));
    // The display chosen for the first workbook is kept: no columns dialog this time.
    await waitFor(() => expect(signal?.aborted).toBe(true));
    await act(async () => finish(await ok({
      task: "articles", provider: null, model: null, status: "deterministic", message: "",
      items: [{ key: "2", candidates: [{
        product_id: CATALOGUE_TUBE, reference: "CAT-TUBE-20", designation: "Tube inox 304L DN20",
        score: 82, reasons: [], warnings: [],
      }], suggestion: null }],
    })));
    await user.click(await screen.findByRole("button", { name: "Doublons possibles" }));
    expect(screen.queryByRole("button", { name: /c’est CAT-TUBE-20/ })).not.toBeInTheDocument();
    expect(previews()).toHaveLength(2);
    expect(previews()[1].body?.rows?.[1][0]).toBe("AUTRE-20");
  });

  it.each(["complete", "stop"] as const)("locks the payer and settings across a 101-article search until it can %s", async (outcome) => {
    const user = userEvent.setup();
    const rows = Array.from({ length: 101 }, (_, index) => [`TUBE-${index}`, ...SHEET_ROWS[1].slice(1)]);
    answers.articles = () => ok({ ...articleReport(), articles: rows.length, new_articles: rows.length,
      proposed_articles: rows.map((_, index) => ({ row: index + 2, without_supply_type: false })),
    });
    answers.sources = () => ok({ defaultProvider: "personal_api_key", providers: PERSONAL_SOURCES });
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    const requests: Array<{ body: Body; signal?: AbortSignal | null }> = [];
    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input, init) => {
      if (String(input) !== SUGGESTIONS || init?.method !== "POST") return fetchMock(input, init);
      const request = { body: JSON.parse(String(init.body)) as Body, signal: init.signal };
      requests.push(request);
      return requests.length === 1 ? pending : ok(answers.suggest(request.body));
    }));
    await openImport(user, workbook([HEADERS, ...rows]));
    await user.click(screen.getByRole("button", { name: "Doublons possibles" }));
    await user.click(screen.getByRole("button", { name: "Chercher les doublons avec l’IA" }));
    expect(requests).toHaveLength(1);

    await toggleAiSettings(user);
    const source = screen.getByLabelText("Propositions");
    expect(source).toBeDisabled();
    expect(screen.getByLabelText("Modèle")).toBeDisabled();
    expect(screen.getByLabelText("Effort de raisonnement")).toBeDisabled();
    await user.selectOptions(source, "");
    expect(source).toHaveValue("personal_api_key");
    await toggleAiSettings(user);
    expect(screen.getByText(/2 demandes et coûter jusqu’à 10,00 € \(10,82 \$ US\)/)).toBeVisible();
    const stop = screen.getByRole("button", { name: "Arrêter" });
    expect(stop).toBeEnabled();
    if (outcome === "stop") {
      await user.click(stop);
      expect(requests[0].signal?.aborted).toBe(true);
    }
    await act(async () => finish(await ok(answers.suggest(requests[0].body))));
    await waitFor(() => expect(requests.map(({ body }) => (body.lines as unknown[]).length)).toEqual(outcome === "stop" ? [100] : [100, 1]));
    for (const { body } of requests) {
      expect(body).toMatchObject({ provider: "personal_api_key", model: "key-a", reasoning_effort: "low" });
    }
    await toggleAiSettings(user);
    const refreshedSource = await unlockedSource();
    await user.selectOptions(refreshedSource, "");
    expect(refreshedSource).toHaveValue("");
  });

  it("hides the earlier all-code conclusion when imported corrections change the proposed values", async () => {
    const user = userEvent.setup();
    answers.suppliers = () => ok(supplierReport({ to_import: 1, for_decision: [], proposed: [
      { row: 2, slot: 1, article_reference: "TUBE-20", supplier_name: "Point P Matériaux" },
    ] }));
    answers.suggest = () => ({
      task: "supplier_codes", provider: "decisions", model: null, status: "available", message: "",
      items: [{ value: "Réf interne", suggestion: { kind: "code", confidence: 1, source: "ai" } }],
    });
    await openImport(user);
    await openSupplierReferences(user);
    await chooseDecisions(user);
    await user.click(screen.getByRole("button", { name: "Vérifier ces codes avec l’IA" }));
    const conclusion = "L’IA lit chacun comme un code de produit.";
    expect(await screen.findByText(conclusion)).toBeVisible();

    const correction = workbook([
      ["Cellule à vérifier", "Valeur d’origine", "Correction à renseigner", "Colonne", "Article", "Identifiant unique à l’export"],
      ["H2", "Réf interne", "Autre référence", "F1_ref", "TUBE-20", "Oui"],
    ], "Corrections");
    await user.upload(screen.getByLabelText("Fichier de corrections"), correction);
    await waitFor(() => expect(supplierPreviews()[1].body?.rows?.[1][7]).toBe("Autre référence"));
    await previewAnswered();
    expect(screen.getByRole("button", { name: "Vérifier ces codes avec l’IA" })).toBeEnabled();
    expect(screen.queryByText(conclusion)).not.toBeInTheDocument();
  });

  it("leaves an unanswered supplier code unreviewed", async () => {
    const user = userEvent.setup();
    answers.suppliers = () => ok(supplierReport({ to_import: 1, for_decision: [], proposed: [
      { row: 2, slot: 1, article_reference: "TUBE-20", supplier_name: "Point P Matériaux" },
    ] }));
    answers.suggest = () => ({
      task: "supplier_codes", provider: "decisions", model: null, status: "partial", message: "Réponse partielle.",
      items: [{ value: "Réf interne", suggestion: null }],
    });
    await openImport(user);
    await openSupplierReferences(user);
    await chooseDecisions(user);
    await user.click(screen.getByRole("button", { name: "Vérifier ces codes avec l’IA" }));
    expect(await screen.findByText(/1 code reste à vérifier/)).toBeVisible();
    expect(screen.queryByText("L’IA lit chacun comme un code de produit.")).not.toBeInTheDocument();
  });

  it("has doubtful codes read by the source chosen, and sets one aside when the office says so (1, 2, 4)", async () => {
    const user = userEvent.setup();
    answers.suppliers = () => ok(supplierReport({
      to_import: 2, for_decision: [],
      proposed: [
        { row: 2, slot: 1, article_reference: "TUBE-20", supplier_name: "Point P Matériaux" },
        { row: 3, slot: 1, article_reference: "COQ-25", supplier_name: "Point P Matériaux" },
      ],
    }));
    answers.suggest = (body) => ({
      task: "supplier_codes", provider: body.provider, model: "gpt-6-luna", status: "available", message: "Propositions à confirmer.",
      items: [{ value: "Réf interne", suggestion: { kind: "none", confidence: 0.9, source: "ai" } }],
    });
    await openImport(user);
    await openSupplierReferences(user);
    // Only the code without a digit is doubtful, and nothing is asked without a source.
    expect(await screen.findByText("1 code proposé ressemble à une note plus qu’à un code (un espace, ou aucun chiffre).")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Vérifier ces codes/ })).not.toBeInTheDocument();

    await chooseDecisions(user);
    await user.click(screen.getByRole("button", { name: "Vérifier ces codes avec l’IA" }));
    await waitFor(() => expect(suggestions()).toEqual([{ task: "supplier_codes", provider: "decisions", values: ["Réf interne"] }]));
    expect(await screen.findByText("Propositions à confirmer.")).toBeVisible();
    expect(supplierPreviews()).toHaveLength(1);

    await user.click(within(screen.getByRole("list", { name: "Codes à écarter" })).getByRole("button", { name: "Écarter Réf interne" }));
    await waitFor(() => expect(supplierPreviews()).toHaveLength(2));
    expect(supplierPreviews()[1].body?.rows?.[1]?.[7]).toBeNull();
    expect(supplierPreviews()[1].body?.rows?.[2]?.[7]).toBe("P-25");
  });

  it("still says the flagged duplicates once a correction drops the search (lot 4a, B2)", async () => {
    const user = userEvent.setup();
    answers.suggest = (body) => ({
      task: "articles", provider: null, model: null, status: "deterministic", message: "",
      items: (body.lines as Array<{ key: string }>).map(({ key }) => ({
        key,
        candidates: [{
          product_id: CATALOGUE_TUBE, reference: `CAT-${key}`, designation: "Article fictif du catalogue", score: 82,
          reasons: ["même type d’article"], warnings: [],
        }],
        suggestion: null,
      })),
    });
    await openImport(user);
    await user.click(screen.getByRole("button", { name: "Doublons possibles" }));
    await user.click(screen.getByRole("button", { name: "Chercher les doublons" }));
    const duplicates = within(await screen.findByRole("list", { name: "Doublons possibles" }));

    // « C'est cet article » is a correction: the search no longer holds, the other flagged draft is still one.
    answers.articles = () => ok({ ...articleReport(), new_articles: 1, already_in_catalogue: 1, proposed_articles: [{ row: 3, without_supply_type: true }] });
    await user.click(duplicates.getByRole("button", { name: "Ne pas créer TUBE-20 : c’est CAT-2" }));
    await waitFor(() => expect(previews()).toHaveLength(2));
    await previewAnswered();
    expect(await screen.findByText("Des doublons signalés restent à examiner. Relancez la recherche après les corrections.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Doublons possibles" })).toHaveTextContent("Doublons possibles1 signalé");

    await user.click(screen.getByRole("button", { name: "Importer 1 article en brouillon" }));
    const recap = within(await screen.findByRole("alertdialog", { name: "Importer 1 article en brouillon ?" }));
    expect(within(recap.getByRole("list", { name: "Avant l’import" })).getAllByRole("listitem").map((item) => item.textContent))
      .toContain("Doublons possibles : 1 signalé, recherche à relancer");
    expect(recap.queryByText("Doublons possibles : non cherchés")).not.toBeInTheDocument();
  });

  it("says the search is to run again once a correction drops it, even with no draft left flagged (lot 4b, 8.1)", async () => {
    const user = userEvent.setup();
    // Only TUBE-20 has a candidate in the catalogue.
    answers.suggest = (body) => ({
      task: "articles", provider: null, model: null, status: "deterministic", message: "",
      items: (body.lines as Array<{ key: string }>).map(({ key }) => ({
        key,
        candidates: key === "2" ? [{
          product_id: CATALOGUE_TUBE, reference: "CAT-2", designation: "Article fictif du catalogue", score: 82,
          reasons: ["même type d’article"], warnings: [],
        }] : [],
        suggestion: null,
      })),
    });
    await openImport(user);
    await user.click(screen.getByRole("button", { name: "Doublons possibles" }));
    await user.click(screen.getByRole("button", { name: "Chercher les doublons" }));
    const duplicates = within(await screen.findByRole("list", { name: "Doublons possibles" }));

    answers.articles = () => ok({ ...articleReport(), new_articles: 1, already_in_catalogue: 1, proposed_articles: [{ row: 3, without_supply_type: true }] });
    await user.click(duplicates.getByRole("button", { name: "Ne pas créer TUBE-20 : c’est CAT-2" }));
    await waitFor(() => expect(previews()).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Doublons possibles" })).toHaveTextContent("Doublons possiblesrecherche à relancer"));

    await user.click(screen.getByRole("button", { name: "Importer 1 article en brouillon" }));
    const recap = within(await screen.findByRole("alertdialog", { name: "Importer 1 article en brouillon ?" }));
    expect(within(recap.getByRole("list", { name: "Avant l’import" })).getAllByRole("listitem").map((item) => item.textContent))
      .toContain("Doublons possibles : recherche à relancer");
  });

  it("still says the search is to run again after a row is set aside or taken back (lot 4b review)", async () => {
    const user = userEvent.setup();
    answers.suggest = (body) => ({
      task: "articles", provider: null, model: null, status: "deterministic", message: "",
      items: (body.lines as Array<{ key: string }>).map(({ key }) => ({ key, candidates: [], suggestion: null })),
    });
    await openImport(user);
    await user.click(screen.getByRole("button", { name: "Doublons possibles" }));
    await user.click(screen.getByRole("button", { name: "Chercher les doublons" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Doublons possibles" })).not.toHaveTextContent("non cherchés"));

    // A row set aside drops the search: it ran on this sheet, so it is to run again.
    await user.click(screen.getByRole("button", { name: "Articles proposés" }));
    const coquille = within(screen.getByRole("table", { name: "Articles proposés en brouillon" })).getByRole("row", { name: /COQ-25/ });
    await user.click(within(coquille).getByRole("button", { name: "Écarter cette ligne" }));
    await waitFor(() => expect(previews()).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Doublons possibles" })).toHaveTextContent("Doublons possiblesrecherche à relancer"));

    await user.click(screen.getByRole("button", { name: "Voir les lignes écartées" }));
    await user.click(screen.getByRole("button", { name: "Réintégrer la ligne 3" }));
    await waitFor(() => expect(previews()).toHaveLength(3));
    await waitFor(() => expect(screen.getByRole("button", { name: "Doublons possibles" })).toHaveTextContent("Doublons possiblesrecherche à relancer"));
  });
});
