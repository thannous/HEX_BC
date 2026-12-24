import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  MaterialRequest,
  MaterialRequestArticleSummary,
  MaterialRequestFile,
  MaterialRequestLine,
} from "@/lib/material-requests/contracts";
import type { MaterialRequestQuote, MaterialRequestQuoteLine } from "@/lib/material-requests/quote-contracts";
import { formatEUR } from "@/lib/money";

/** The amount as the screen writes it, spaces as the queries read them (no-break spaces normalised). */
const euros = (cents: number) => formatEUR(cents).replace(/\s/g, " ");

/**
 * Failure modes, written before the screen (TI-691, lot 2 « l'achat », delivery 2 « consultation »). The office
 * asks suppliers for a price with a message it copies into WhatsApp (MergeOne sends nothing), attaches what comes
 * back, prices it and retains one quote. Each of these would buy at the wrong price, tell a competitor who supplies
 * us, or lose the office's work:
 *  1. the usual supplier's message misses its reference there, or is offered to copy before the references are
 *     read (the message copied would then differ from the one recorded);
 *  2. a competition message carries a reference: the usual supplier's, the article's internal one, or the one the
 *     technician wrote;
 *  3. « Copier » copies another text than the one shown, or a refused copy is silent;
 *  4. « Consultation envoyée » records another message than the one copied, other lines (one without supplier, one
 *     already priced) or the wrong variant, or a refusal (the supplier already has a quote) is silent;
 *  5. a line without supplier is consulted, or is not said apart with what to do;
 *  6. a typed price is lost when its save is refused, or another amount is saved (« 12,50 » is 1250 cents), or an
 *     unreadable one is sent;
 *  7. « Retenir ce devis » is offered before the quote is received and every line priced, or while a refused price
 *     is on screen, or without saying why not;
 *  8. once a quote is retained, the lines do not show its supplier and unit prices as the server answered, or the
 *     competing quotes still look open;
 *  9. a retained or closed quote can still be changed (prices, files, actions), or a quote is closed without a
 *     confirmation;
 * 10. a reader is offered a message, a copy, a send, a price input or an action;
 * 11. the supplier's PDF is not attached to its quote (prepared with the quote's id, sent as a PDF), is listed
 *     among the originals, or cannot be opened.
 * Independent review of delivery 2:
 * 12. a line whose only words are a reference is put in competition as is, without the office being told it
 *     needs a type first;
 * 13. a retained quote keeps its supplier « consulted »: lines added later for that supplier can no longer be asked;
 *     or a competitor consulted for other lines reads as consulted for these, or the server's refusal for that
 *     reason is said in code words;
 * 14. a sub-cent price (0,034 €) cannot be entered, or is entered for 1 unit when the supplier gave it for 100, or a
 *     total multiplies the price for 100 by the quantity.
 * Review of PR #279:
 * 15. a saved price replaced by text that cannot be read (« 12,505 ») leaves « Retenir ce devis » offered: the
 *     retain would apply the saved price while the field shows another one;
 * 16. the first read of the quotes answers after a consultation was recorded and erases it from the screen, which
 *     then offers « Consultation envoyée » again; or « Consultation envoyée » is offered before the screen knows
 *     which consultations exist.
 * 17. a quote is retained while one of its lines is a draft (what is bought would not be what was checked): at the
 *     gesture, or at its turn in the queue after the line was reopened; or the server's refusal is not said.
 * 18. after a refused price (the field shows 20 €, 10 € is saved), choosing « pour 100 » saves the saved 10 € for
 *     100 and releases « Retenir ce devis », which would apply 10 € les 100 while the field shows 20 €; or a lot
 *     change sends something while the price shown cannot be read.
 * 19. (TI-691, the owner's walk of 2026-11-14) a quote whose « Montant HT du devis » differs from the total of its
 *     lines (343 € for 340 €) is retained without a word: the gap is not shown, the retain does not ask to account
 *     for it, or the card does not say the order is made from the line prices.
 * 19b. (the owner's quote of 22/11/2026, 276,30 € of lines and « Fdp » for 310,21 €) the gap cannot be counted as
 *     shipping (or as a discount) in one gesture, the card does not total lines + shipping - discount, the gap stays
 *     once they are, or a discount larger than the lines and the shipping lets the quote be retained.
 * 19c. (Codex review of PR #490) a shipping or discount whose save was refused, or whose text cannot be read, lets the
 *     quote be retained on the saved amount, which the purchase order would then carry instead of the one shown.
 * TI-691, the member's own template and the company's (« paramétrer le texte pour l’envoi fournisseur ») and the
 * retouch before copying:
 * 20. the message does not follow the member's template, else the company's; a competitor's message names another
 *     supplier, or a retouch for one competitor shows in another's message;
 * 21. « Copier » or « Consultation envoyée » takes another text than the one shown after a retouch; the generated
 *     text cannot be brought back;
 * 22. an empty text, or one over the recorded bound, is copied or recorded, or cut; the reason is not said;
 * 23. the generated text changes under a retouch (lines, supplier, template) and the stale list is copied unnoticed;
 * 24. a competition text that names a known reference (typed in a retouch) is copied without a warning, or the
 *     warning blocks it;
 * 25. a template that cannot be read is silently replaced by today's message.
 * Review of PR #463:
 * 26. where the templates are not installed yet (migration not applied), the devis step offers no message at all;
 * 27. « Modifier mon modèle » leaves the page and drops the retouches without a word;
 * 28. the competition warning is not tied to the text it is about, or misses a reference retyped « NA 4471 ».
 * 29. (TI-690/TI-691, owner 2026-11-22) a template's {conditionnement} does not write the whole usual packagings of a
 *     line's article, in the usual supplier's message and a competitor's alike, or writes something for a line whose
 *     article has no usual packaging.
 */

const { storageFromMock, uploadToSignedUrlMock } = vi.hoisted(() => ({
  storageFromMock: vi.fn(),
  uploadToSignedUrlMock: vi.fn(),
}));
vi.mock("@/lib/material-requests/source-text", () => ({ splitSourceText: vi.fn() }));
vi.mock("@/lib/auth/user-context", () => ({ useOptionalUserContext: () => ({ profile: { id: "buyer" } }) }));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: "buyer" } } }, error: null }) },
    storage: { from: storageFromMock },
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));

import { MaterialRequestEditor } from "@/components/material-requests/MaterialRequestEditor";
import type { MaterialRequestEditorApi } from "@/components/material-requests/useMaterialRequestEditor";
import { useMaterialRequestQuotes } from "@/components/material-requests/useMaterialRequestQuotes";
import { ConsultationMessageBlock } from "@/components/material-requests/ConsultationRecipients";
import { MATERIAL_REQUEST_QUOTE_MESSAGE_MAX } from "@/lib/material-requests/quote-contracts";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const LINE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LINE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LINE_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ARTICLE_1 = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1";
const ARTICLE_2 = "a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2";
const ALPHA = "f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1";
const BETA = "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2";
const GAMMA = "f3f3f3f3-f3f3-4f3f-8f3f-f3f3f3f3f3f3";
const QUOTE_A = "9a9a9a9a-9a9a-49a9-89a9-9a9a9a9a9a9a";
const QUOTE_B = "9b9b9b9b-9b9b-49b9-89b9-9b9b9b9b9b9b";
const QUOTE_G = "9c9c9c9c-9c9c-49c9-89c9-9c9c9c9c9c9c";
const FILE_PDF = "8f8f8f8f-8f8f-48f8-88f8-8f8f8f8f8f8f";
const BASE = `/api/affaires/${PROJECT_ID}/material-requests/${REQUEST_ID}`;
const QUOTES = `${BASE}/quotes`;
const PROPOSALS = `${BASE}/supplier-proposals`;
const TEMPLATES = "GET /api/consultation-message-templates";
const AFFAIRE = "Résidence des Tilleuls";
const SUPPLIERS = [
  { id: ALPHA, name: "Négoce Alpha", label: "Négoce Alpha" },
  { id: BETA, name: "Comptoir Bêta", label: "Comptoir Bêta" },
  { id: GAMMA, name: "Dépôt Gamma", label: "Dépôt Gamma" },
];

/** `price_per` (review of delivery 2): a price is in whole cents for that many units, on quote and request lines. */
type Line = MaterialRequestLine;
type QuoteLine = MaterialRequestQuoteLine;
type Quote = MaterialRequestQuote;

function line(partial: Partial<Line> = {}): Line {
  return {
    id: LINE_A,
    request_id: REQUEST_ID,
    position: 1,
    original_text: "20 coudes inox 50",
    quantity: 20,
    quantity_doubtful: false,
    unit: "u",
    dimension: "DN 50",
    no_dimension: false,
    product_type: "Coude 90°",
    material: "Inox 316L",
    material_precision: null,
    reference: null,
    supplier_id: ALPHA,
    zone: null,
    imputation: "project",
    overhead_category: null,
    duplicate_acknowledged: false,
    status: "draft",
    validated_at: null,
    product_id: ARTICLE_1,
    product_match: "reference",
    unit_price_ht_cents: null,
    price_per: 1,
    price_quote_id: null,
    ...partial,
  };
}

const TEE = { id: LINE_B, position: 2, original_text: "4 tés inox 50", quantity: 4, product_type: "Té égal", product_id: ARTICLE_2 };
/** A quote is retained only on validated lines (review of PR #279). */
const VALIDATED = { status: "validated" as const, validated_at: "2026-11-13T09:00:00.000Z" };

function request(partial: Partial<MaterialRequest> = {}): MaterialRequest {
  return {
    id: REQUEST_ID,
    project_id: PROJECT_ID,
    technician_id: null,
    requested_on: "2026-11-12",
    needed_on: null,
    delivery_place: null,
    is_urgent: false,
    presumed_material: null,
    material_confirmed: false,
    presumed_supplier_id: null,
    supplier_confirmed: false,
    source_text: null,
    note: null,
    created_at: "2026-11-12T08:00:00.000Z",
    updated_at: "2026-11-12T08:00:00.000Z",
    ...partial,
  };
}

function article(partial: Partial<MaterialRequestArticleSummary> = {}): MaterialRequestArticleSummary {
  return {
    id: ARTICLE_1,
    reference: "CD-I316-50",
    designation: "Coude 90° inox 316L DN 50",
    product_type: "Coude 90°",
    material: "Inox 316L",
    dimensions: "DN 50",
    unit: "u",
    catalogue_status: "validated",
    created_from_material_request: false,
    supply_type_name: "Inox",
    usual_packaging: null,
    ...partial,
  };
}

function quote(partial: Partial<Quote> = {}): Quote {
  return {
    id: QUOTE_A,
    request_id: REQUEST_ID,
    supplier_id: ALPHA,
    supplier_name: "Négoce Alpha",
    status: "requested",
    with_references: true,
    message: "Bonjour, pouvez-vous me faire un prix pour l’affaire Résidence des Tilleuls :\n- 20 u Coude 90° — réf. NA-4471\nMerci !",
    requested_at: "2026-11-12T09:00:00.000Z",
    received_at: null,
    amount_ht_cents: null,
    shipping_ht_cents: null,
    discount_ht_cents: null,
    notes: null,
    retained_at: null,
    closed_at: null,
    lines: [
      { line_id: LINE_A, unit_price_ht_cents: null, price_per: 1 },
      { line_id: LINE_B, unit_price_ht_cents: null, price_per: 1 },
    ],
    files: [],
    ...partial,
  };
}

function pdfFile(partial: Partial<MaterialRequestFile> = {}): MaterialRequestFile {
  return {
    id: FILE_PDF,
    request_id: REQUEST_ID,
    quote_id: QUOTE_A,
    file_name: "devis-alpha.pdf",
    mime_type: "application/pdf",
    byte_size: PDF.length,
    rotation: 0,
    created_at: "2026-11-13T10:00:00.000Z",
    ...partial,
  };
}

/** A tiny PDF, invented here: one empty page. */
const PDF = [
  "%PDF-1.4",
  "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
  "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
  "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj",
  "trailer << /Root 1 0 R >>",
  "%%EOF",
].join("\n");

type Reply = { status?: number; data?: unknown; error?: { code: string; message: string; details?: unknown } };
type Route = Reply | ((body: unknown) => Reply | Promise<Reply>);
type Call = { method: string; path: string; body: unknown };

let calls: Call[] = [];

function mockApi(routes: Record<string, Route>) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const path = String(input);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ method, path, body });
      const route = routes[`${method} ${path}`];
      const reply: Reply =
        route === undefined
          ? { status: 404, error: { code: "NOT_FOUND", message: `Route absente du test : ${method} ${path}` } }
          : typeof route === "function"
            ? await route(body)
            : route;
      const status = reply.status ?? 200;
      const payload = reply.error ? { ok: false, error: reply.error } : { ok: true, data: reply.data };
      return { ok: status < 400, status, json: async () => payload, blob: async () => new Blob([]) };
    }),
  );
}

function detail(options: {
  lines: MaterialRequestLine[];
  request?: Partial<MaterialRequest>;
  canWrite?: boolean;
  firstArticle?: Partial<MaterialRequestArticleSummary>;
}) {
  return {
    request: request(options.request),
    technician: null,
    files: [],
    lines: options.lines,
    articles: { [ARTICLE_1]: article(options.firstArticle), [ARTICLE_2]: article({ id: ARTICLE_2, reference: "TE-I316-50", designation: "Té égal inox 316L DN 50", product_type: "Té égal" }) },
    canWrite: options.canWrite ?? true,
    materialOptions: ["Inox 316L"],
    supplierOptions: SUPPLIERS,
  };
}

/** The references at the lines' supplier, as the proposals route answers them. */
function references(entries: Record<string, string | null>) {
  return {
    data: {
      lines: {},
      references: Object.fromEntries(
        Object.entries(entries).map(([lineId, sku]) => [lineId, { supplier_sku: sku, product_url: null }]),
      ),
    },
  };
}

function writes(): Call[] {
  return calls.filter((call) => call.method !== "GET");
}

function reads(path: string): Call[] {
  return calls.filter((call) => call.method === "GET" && call.path === path);
}

async function openEditor(routes: Record<string, Route>, options: { canEditCatalogue?: boolean } = {}) {
  mockApi({
    "GET /api/material-request-technicians": { data: { items: [] } },
    [`GET ${BASE}/candidates`]: { data: { lines: {} } },
    // TI-691: no template of the member nor of the company: today's message.
    [TEMPLATES]: { data: { personal: null, company: null, can_edit_company: false, available: true } },
    ...routes,
  });
  const user = userEvent.setup();
  // The page shows one step at a time: the address names the one these tests read.
  window.history.replaceState(null, "", "?etape=devis");
  render(
    <MaterialRequestEditor
      projectId={PROJECT_ID}
      requestId={REQUEST_ID}
      affaireName={AFFAIRE}
      canEditCatalogue={options.canEditCatalogue ?? false}
    />,
  );
  await screen.findByRole("heading", { name: "Dossier fournisseur" });
  return user;
}

/** The chosen design shows one supplier dossier; selection must not change its prices or status. */
async function selectQuote(user: ReturnType<typeof userEvent.setup>, supplier: string) {
  await user.click(await screen.findByRole("button", { name: new RegExp(`^Consulter le devis ${supplier} du`) }));
}

function quoteCard(supplier: string) {
  return screen.getByRole("article", { name: `Devis ${supplier}` });
}

/**
 * A competitor added through the searchable picker of « Mettre en concurrence » (TI-691). The search opens from the
 * dashed card under the recipients, and closes once a supplier is added.
 */
async function addCompetitor(user: ReturnType<typeof userEvent.setup>, supplier: string, group = "Négoce Alpha") {
  await openSearch(user, group);
  const input = screen.getByRole("combobox", { name: "Ajouter un fournisseur" });
  await user.click(input);
  await user.type(input, supplier.slice(0, 4));
  await user.click(await screen.findByRole("option", { name: supplier }));
}

/** Opens the search of « Mettre en concurrence » of a group, unless it is open. */
async function openSearch(user: ReturnType<typeof userEvent.setup>, group = "Négoce Alpha") {
  const entry = await screen.findByRole("button", { name: `Mettre en concurrence les lignes de ${group}` });
  if (entry.getAttribute("aria-expanded") !== "true") await user.click(entry);
}

/** The recipient cards of a group: a vertical tab list, the usual supplier first. */
function recipients(group = "Négoce Alpha") {
  return screen.getByRole("tablist", { name: `Destinataires de la consultation, ${group}` });
}

function recipient(name: string, group = "Négoce Alpha") {
  return within(recipients(group)).getByRole("tab", { name: new RegExp(`^${name}`) });
}

/** Opens a step of the page (1 lines, 2 quotes, 3 purchase orders), as the office does: one is shown at a time. */
async function openStep(user: ReturnType<typeof userEvent.setup>, step: 1 | 2 | 3) {
  await user.click(screen.getByRole("tab", { name: new RegExp(`^Étape ${step} :`) }));
}

describe("consultation of suppliers", () => {
  beforeEach(() => {
    uploadToSignedUrlMock.mockReset();
    uploadToSignedUrlMock.mockImplementation(async (path: string) => ({ data: { path }, error: null }));
    storageFromMock.mockReset();
    storageFromMock.mockReturnValue({ uploadToSignedUrl: uploadToSignedUrlMock });
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", window.location.pathname);
    vi.unstubAllGlobals();
  });

  it("copies the usual supplier's message with its references, and records that very message as sent (1, 3, 4, 5)", async () => {
    const lines = [
      line(),
      line(TEE),
      line({ id: LINE_C, position: 3, supplier_id: null, product_type: "Bride plate", product_id: null, product_match: null, original_text: "2 brides 50" }),
    ];
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines, request: { delivery_place: "site" } }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: { data: { items: [] } },
      [`POST ${QUOTES}`]: (body) => {
        const input = body as { supplier_id: string; line_ids: string[]; with_references: boolean; message: string };
        return {
          status: 201,
          data: {
            item: quote({
              message: input.message,
              lines: input.line_ids.map((line_id) => ({ line_id, unit_price_ht_cents: null, price_per: 1 })),
            }),
          },
        };
      },
    });
    const expected = [
      "Bonjour, pouvez-vous me faire un prix pour l’affaire Résidence des Tilleuls :",
      "- 20 u x Coude 90°, DN 50, Inox 316L (réf. NA-4471)",
      "- 4 u x Té égal, DN 50, Inox 316L",
      "Livraison : chantier",
      "Merci !",
    ].join("\n");

    const message = await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });
    expect(message).toHaveValue(expected);
    // TI-691: the office may retouch the text before copying it.
    expect(message).not.toHaveAttribute("readonly");
    // The line without supplier is said apart, with what to do, and is in no message.
    expect(screen.getByText("Sans fournisseur :")).toBeVisible();
    expect(screen.getByRole("button", { name: "Choisir les fournisseurs, à l’étape Lignes" })).toBeVisible();
    expect(screen.getByText("Bride plate DN 50")).toBeVisible();
    expect(screen.getByRole("button", { name: "Préparer une consultation pour Négoce Alpha" })).toHaveTextContent("À consulter");

    await user.click(screen.getByRole("button", { name: "Copier le message pour Négoce Alpha" }));
    expect(await screen.findByText("Message copié.")).toBeVisible();
    expect(await navigator.clipboard.readText()).toBe(expected);
    // Copied is not sent: nothing is recorded before the office says so.
    expect(writes()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Consultation envoyée à Négoce Alpha" }));

    expect(await screen.findByText("Envoyée le 12/11")).toBeVisible();
    expect(writes()).toEqual([
      {
        method: "POST",
        path: QUOTES,
        body: { supplier_id: ALPHA, line_ids: [LINE_A, LINE_B], with_references: true, message: expected },
      },
    ]);
    // Recorded once: the button gives way to the date, and the quote is listed, asked and awaited.
    expect(screen.queryByRole("button", { name: "Consultation envoyée à Négoce Alpha" })).not.toBeInTheDocument();
    const card = quoteCard("Négoce Alpha");
    expect(within(card).getByText("Demandé le 12/11/2026")).toBeVisible();
    expect(within(card).getByText("avec références")).toBeVisible();
    expect(within(card).getByText("Demandé le 12/11/2026")).toBeVisible();
  });

  it("keeps the created quote selected when a refused price refresh discovers a later quote for that supplier", async () => {
    let items: Quote[] = [];
    const first = quote({ lines: [{ line_id: LINE_A, unit_price_ht_cents: null, price_per: 1 }] });
    const later = quote({ id: QUOTE_B, requested_at: "2026-11-13T10:00:00.000Z", lines: [{ line_id: LINE_A, unit_price_ht_cents: null, price_per: 1 }] });
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED)] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471" }),
      [`GET ${QUOTES}`]: () => ({ data: { items } }),
      [`POST ${QUOTES}`]: () => { items = [first]; return { status: 201, data: { item: first } }; },
      [`PATCH ${QUOTES}/${QUOTE_A}`]: () => {
        items = [{ ...first, status: "closed", closed_at: "2026-11-13T09:00:00.000Z" }, later];
        return { status: 409, error: { code: "MATERIAL_REQUEST_QUOTE_READ_ONLY", message: "Ce devis a été clos entre-temps." } };
      },
    });
    await user.click(await screen.findByRole("button", { name: "Consultation envoyée à Négoce Alpha" }));
    const price = await screen.findByRole("textbox", { name: "Prix unitaire HT, ligne 1, Négoce Alpha" });
    await user.type(price, "15,00");
    await user.tab();
    const original = await screen.findByRole("button", { name: "Consulter le devis Négoce Alpha du 12/11/2026 (Clos)" });
    expect(original).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Consulter le devis Négoce Alpha du 13/11/2026 (Demandé)" })).toHaveAttribute("aria-pressed", "false");
    expect(within(quoteCard("Négoce Alpha")).getByText(/ · clos le \d/)).toBeVisible();
  });

  it("offers the message only once the references at the supplier are read (1)", async () => {
    let answer!: (reply: Reply) => void;
    await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line()] }) },
      [`GET ${PROPOSALS}`]: () => new Promise<Reply>((resolve) => (answer = resolve)),
      [`GET ${QUOTES}`]: { data: { items: [] } },
    });

    expect(await screen.findByText("Lecture des références chez Négoce Alpha…")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message pour Négoce Alpha" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Consultation envoyée à Négoce Alpha" })).not.toBeInTheDocument();

    answer(references({ [LINE_A]: "NA-4471" }));

    expect(await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" })).toHaveValue(
      "Bonjour, pouvez-vous me faire un prix pour l’affaire Résidence des Tilleuls :\n- 20 u x Coude 90°, DN 50, Inox 316L (réf. NA-4471)\nMerci !",
    );
  });

  it("puts other suppliers in competition with a message that names no reference at all (2, 3, 4)", async () => {
    let quotes: Quote[] = [];
    const user = await openEditor({
      // The technician wrote a reference, the article has an internal one, Alpha has its own.
      [`GET ${BASE}`]: { data: detail({ lines: [line({ reference: "471205" })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471" }),
      [`GET ${QUOTES}`]: () => ({ data: { items: quotes } }),
      [`POST ${QUOTES}`]: (body) => {
        const input = body as { supplier_id: string; line_ids: string[]; with_references: boolean; message: string };
        if (input.supplier_id === GAMMA) {
          // Recorded meanwhile from another tab: the server refuses a second one.
          quotes = [...quotes, quote({ id: QUOTE_G, supplier_id: GAMMA, supplier_name: "Dépôt Gamma", with_references: false })];
          return {
            status: 409,
            error: { code: "MATERIAL_REQUEST_QUOTE_SUPPLIER_OPEN", message: "Dépôt Gamma a déjà un devis en cours pour cette demande." },
          };
        }
        const item = quote({
          id: QUOTE_B,
          supplier_id: input.supplier_id,
          supplier_name: "Comptoir Bêta",
          with_references: input.with_references,
          message: input.message,
          lines: input.line_ids.map((line_id) => ({ line_id, unit_price_ht_cents: null, price_per: 1 })),
        });
        quotes = [...quotes, item];
        return { status: 201, data: { item } };
      },
    });
    const competition = [
      "Bonjour, pouvez-vous me faire un prix pour l’affaire Résidence des Tilleuls :",
      "- 20 u x Coude 90°, DN 50, Inox 316L",
      "Merci !",
    ].join("\n");

    const toggle = await screen.findByRole("button", { name: "Mettre en concurrence les lignes de Négoce Alpha" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    // The usual supplier is not its own competitor.
    expect(screen.queryByRole("checkbox", { name: "Négoce Alpha" })).not.toBeInTheDocument();
    await addCompetitor(user, "Comptoir Bêta");

    const message = screen.getByRole("textbox", { name: "Message pour Comptoir Bêta" });
    expect(message).toHaveValue(competition);
    expect((message as HTMLTextAreaElement).value).not.toMatch(/réf|NA-4471|471205|CD-I316/i);

    // A copy the browser refuses is said, so the office copies by hand.
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new DOMException("Refusé", "NotAllowedError"));
    await user.click(screen.getByRole("button", { name: "Copier le message pour Comptoir Bêta" }));
    expect(
      await screen.findByText("La copie a été refusée par le navigateur : sélectionnez le texte et copiez-le à la main."),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Consultation envoyée à Comptoir Bêta" }));
    await waitFor(() => expect(quoteCard("Comptoir Bêta")).toBeVisible());
    expect(writes()).toEqual([
      {
        method: "POST",
        path: QUOTES,
        body: { supplier_id: BETA, line_ids: [LINE_A], with_references: false, message: competition },
      },
    ]);
    expect(within(quoteCard("Comptoir Bêta")).getByText("mise en concurrence")).toBeVisible();

    // A refusal is said beside the button in plain words, not the server's code, and the quotes are read again so
    // the screen shows the consultation recorded meanwhile.
    await user.click(screen.getByRole("button", { name: "Préparer une consultation pour Négoce Alpha" }));
    await addCompetitor(user, "Dépôt Gamma");
    const readsBefore = reads(QUOTES).length;
    await user.click(screen.getByRole("button", { name: "Consultation envoyée à Dépôt Gamma" }));
    expect(
      await screen.findByText(
        "Non enregistré : Dépôt Gamma a déjà une consultation en cours pour cette demande : retenez ou fermez d’abord son devis (« Clore »), puis consultez-le de nouveau.",
      ),
    ).toBeVisible();
    await waitFor(() => expect(reads(QUOTES).length).toBeGreaterThan(readsBefore));
    await selectQuote(user, "Dépôt Gamma");
    expect(await screen.findByRole("article", { name: "Devis Dépôt Gamma" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Consultation envoyée à Dépôt Gamma" })).not.toBeInTheDocument();
  });

  it("asks for a type before putting in competition a line whose only words carry a reference (12)", async () => {
    const user = await openEditor({
      [`GET ${BASE}`]: {
        data: detail({
          lines: [
            line(),
            line({ ...TEE, product_type: null, product_id: null, product_match: null, dimension: null, material: null, original_text: "réf NA-4471 x4", reference: "NA-4471" }),
          ],
        }),
      },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471" }),
      [`GET ${QUOTES}`]: { data: { items: [] } },
    });

    // The usual supplier still sees the technician's own words when the line has no type.
    expect(await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" })).toHaveValue(
      "Bonjour, pouvez-vous me faire un prix pour l’affaire Résidence des Tilleuls :\n- 20 u x Coude 90°, DN 50, Inox 316L (réf. NA-4471)\n- 4 u x réf NA-4471 x4\nMerci !",
    );
    await addCompetitor(user, "Comptoir Bêta");
    // Said beside the competitor's message, where the line would be named.
    const asked = screen.getByText("Avant la mise en concurrence, donnez un type à l’étape Lignes :");
    expect(asked).toBeVisible();
    expect(within(asked.parentElement as HTMLElement).getByRole("listitem")).toHaveTextContent("« réf NA-4471 x4 »");

    const message = screen.getByRole("textbox", { name: "Message pour Comptoir Bêta" });
    expect(message).toHaveValue(
      "Bonjour, pouvez-vous me faire un prix pour l’affaire Résidence des Tilleuls :\n- 20 u x Coude 90°, DN 50, Inox 316L\n- 4 u x Article à préciser (ligne 2)\nMerci !",
    );
    expect((message as HTMLTextAreaElement).value).not.toMatch(/NA-4471|r[ée]f/i);
  });

  it("consults again the lines added after its supplier's quote was retained (13)", async () => {
    const user = await openEditor({
      [`GET ${BASE}`]: {
        data: detail({
          lines: [
            line({ unit_price_ht_cents: 1250, price_quote_id: QUOTE_A, price_per: 1 }),
            line({ ...TEE, id: LINE_C, position: 3 }),
          ],
        }),
      },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_C]: null }),
      [`GET ${QUOTES}`]: {
        data: {
          items: [
            quote({
              status: "retained",
              received_at: "2026-11-13T10:00:00.000Z",
              retained_at: "2026-11-14T08:00:00.000Z",
              lines: [{ line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 }],
            }),
          ],
        },
      },
      [`POST ${QUOTES}`]: (body) => ({
        status: 201,
        data: { item: quote({ id: QUOTE_B, message: (body as { message: string }).message, lines: [{ line_id: LINE_C, unit_price_ht_cents: null, price_per: 1 }] }) },
      }),
    });

    const group = await screen.findByRole("group", { name: "Négoce Alpha" });
    expect(within(group).getByText("2 lignes · 1 au prix retenu")).toBeVisible();
    // The message waits for the references at Alpha.
    expect(await within(group).findByRole("textbox", { name: "Message pour Négoce Alpha" })).toHaveValue(
      "Bonjour, pouvez-vous me faire un prix pour l’affaire Résidence des Tilleuls :\n- 4 u x Té égal, DN 50, Inox 316L\nMerci !",
    );
    await user.click(within(group).getByRole("button", { name: "Consultation envoyée à Négoce Alpha" }));

    expect(await within(group).findByText("Envoyée le 12/11")).toBeVisible();
    expect(writes()).toEqual([
      {
        method: "POST",
        path: QUOTES,
        body: {
          supplier_id: ALPHA,
          line_ids: [LINE_C],
          with_references: true,
          message: "Bonjour, pouvez-vous me faire un prix pour l’affaire Résidence des Tilleuls :\n- 4 u x Té égal, DN 50, Inox 316L\nMerci !",
        },
      },
    ]);
  });

  it("says plainly that a competitor is already consulted for other lines, and records nothing (13)", async () => {
    const user = await openEditor({
      [`GET ${BASE}`]: {
        data: detail({ lines: [line(), line({ ...TEE, id: LINE_C, position: 3, supplier_id: GAMMA })] }),
      },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_C]: null }),
      // Bêta is asked for the line bought from Gamma, not for Alpha's.
      [`GET ${QUOTES}`]: {
        data: {
          items: [
            quote({
              id: QUOTE_B,
              supplier_id: BETA,
              supplier_name: "Comptoir Bêta",
              with_references: false,
              lines: [{ line_id: LINE_C, unit_price_ht_cents: null, price_per: 1 }],
            }),
          ],
        },
      },
    });

    await user.click(await screen.findByRole("button", { name: "Mettre en concurrence les lignes de Négoce Alpha" }));
    await addCompetitor(user, "Comptoir Bêta");

    expect(
      screen.getByText(
        "Comptoir Bêta a déjà une consultation en cours pour d’autres lignes de cette demande : retenez ou fermez d’abord son devis (« Clore »), puis consultez-le de nouveau.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Consultation envoyée à Comptoir Bêta" })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Envoyée le/)).not.toBeInTheDocument();
    expect(writes()).toEqual([]);
  });

  it("enters a sub-cent price for 100 or 10 units, sends it with the price, and totals it per unit (14)", async () => {
    let stored = quote({ status: "received", received_at: "2026-11-13T10:00:00.000Z" });
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(), line(TEE)] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: (body) => {
        for (const price of (body as { lines: QuoteLine[] }).lines) {
          stored = { ...stored, lines: stored.lines.map((entry) => (entry.line_id === price.line_id ? price : entry)) };
        }
        return { data: { item: stored } };
      },
    });
    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });

    // Chosen before the price: nothing to save yet, the choice goes with the price.
    await user.selectOptions(within(card).getByRole("combobox", { name: "Prix donné pour, ligne 2, Négoce Alpha" }), "100");
    expect(writes()).toEqual([]);
    await user.type(within(card).getByRole("textbox", { name: "Prix unitaire HT, ligne 2, Négoce Alpha" }), "3,40");
    await user.tab();
    await waitFor(() =>
      expect(writes()).toEqual([
        {
          method: "PATCH",
          path: `${QUOTES}/${QUOTE_A}`,
          body: { lines: [{ line_id: LINE_B, unit_price_ht_cents: 340, price_per: 100 }] },
        },
      ]),
    );
    // 4 u at 3,40 € les 100: 0,136 €, rounded to the cent.
    expect(await within(card).findByText(`${euros(14)} HT`)).toBeVisible();

    // Chosen after the price: the price is sent again with it.
    await user.type(within(card).getByRole("textbox", { name: "Prix unitaire HT, ligne 1, Négoce Alpha" }), "12,50");
    await user.tab();
    await user.selectOptions(within(card).getByRole("combobox", { name: "Prix donné pour, ligne 1, Négoce Alpha" }), "10");
    await waitFor(() => expect(writes()).toHaveLength(3));
    expect(writes()[2].body).toEqual({ lines: [{ line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 10 }] });
    // Label and amount are now aligned separately; retain the exact monetary sentence assertion.
    await waitFor(() => expect(within(card).getByText("Total des lignes :").closest("p")?.textContent?.replace(/\s/g, " ")).toBe(`Total des lignes : ${euros(2500 + 14)} HT`));
  });

  it("holds « Retenir ce devis » while a price on screen cannot be read, until it is corrected or given up (15)", async () => {
    let stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      lines: [
        { line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 },
        { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 },
      ],
    });
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: (body) => {
        for (const price of (body as { lines: QuoteLine[] }).lines) {
          stored = { ...stored, lines: stored.lines.map((entry) => (entry.line_id === price.line_id ? price : entry)) };
        }
        return { data: { item: stored } };
      },
    });
    const retain = await screen.findByRole("button", { name: "Retenir ce devis (Négoce Alpha)" });
    const first = screen.getByRole("textbox", { name: "Prix unitaire HT, ligne 1, Négoce Alpha" });
    const second = screen.getByRole("textbox", { name: "Prix unitaire HT, ligne 2, Négoce Alpha" });
    expect(retain).toBeEnabled();

    await user.clear(first);
    await user.type(first, "12,505");
    await user.tab();
    expect(retain).toBeDisabled();
    expect(retain).toHaveAccessibleDescription("Le prix de la ligne Coude 90° DN 50 n’est pas lisible.");
    expect(writes()).toEqual([]);

    // Corrected: saved, and the quote may be retained on what the field shows.
    await user.clear(first);
    await user.type(first, "12,60");
    await user.tab();
    await waitFor(() => expect(retain).toBeEnabled());
    expect(writes()).toEqual([
      { method: "PATCH", path: `${QUOTES}/${QUOTE_A}`, body: { lines: [{ line_id: LINE_A, unit_price_ht_cents: 1260, price_per: 1 }] } },
    ]);

    // Given up: Escape shows the saved price again, which is the one a retain applies.
    await user.clear(second);
    await user.type(second, "4,0x");
    expect(retain).toBeDisabled();
    expect(retain).toHaveAccessibleDescription("Le prix de la ligne Té égal DN 50 n’est pas lisible.");
    await user.keyboard("{Escape}");
    expect(second).toHaveValue("4,00");
    expect(retain).toBeEnabled();
    expect(writes()).toHaveLength(1);
  });

  it("offers « Consultation envoyée » only once the consultations already recorded are read (16)", async () => {
    let answer!: (reply: Reply) => void;
    await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line()] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471" }),
      [`GET ${QUOTES}`]: () => new Promise<Reply>((resolve) => (answer = resolve)),
    });

    const send = await screen.findByRole("button", { name: "Consultation envoyée à Négoce Alpha" });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription("Lecture des consultations déjà envoyées…");

    // Recorded meanwhile, from another tab: once read, the screen shows it instead of offering it again.
    answer({ data: { items: [quote({ lines: [{ line_id: LINE_A, unit_price_ht_cents: null, price_per: 1 }] })] } });
    expect(await screen.findByText("Envoyée le 12/11")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Consultation envoyée à Négoce Alpha" })).not.toBeInTheDocument();
  });

  it("keeps a consultation just recorded when the first read of the quotes answers after it (16)", async () => {
    let answer!: (reply: Reply) => void;
    mockApi({
      [`GET ${QUOTES}`]: () => new Promise<Reply>((resolve) => (answer = resolve)),
      [`POST ${QUOTES}`]: { status: 201, data: { item: quote() } },
    });
    // The editor's queue of writes, as it runs them: one after the other, in the order they were asked.
    let tail: Promise<unknown> = Promise.resolve();
    const queueWrite = <T,>(call: () => Promise<T>): Promise<T> => {
      const next = tail.then(call, call);
      tail = next.catch(() => undefined);
      return next;
    };
    const editor = { projectId: PROJECT_ID, requestId: REQUEST_ID, queueWrite, mergeServerLines: vi.fn() };
    const { result } = renderHook(() => useMaterialRequestQuotes(editor as unknown as MaterialRequestEditorApi));

    let created!: Promise<unknown>;
    act(() => {
      created = result.current.createQuote(
        { supplier_id: ALPHA, line_ids: [LINE_A, LINE_B], with_references: true, message: "Bonjour" },
        "Négoce Alpha",
      );
    });
    // The read started first answers last, without the quote it could not know about.
    await waitFor(() => expect(answer).toBeTypeOf("function"));
    await act(async () => answer({ data: { items: [] } }));
    await act(async () => {
      await created;
    });

    expect(result.current.status).toBe("ready");
    expect(result.current.items.map((item) => item.id)).toEqual([QUOTE_A]);
  });

  it("holds « Retenir ce devis » while a line of the quote is a draft, and offers it once validated (17)", async () => {
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(), line(TEE)] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: {
        data: {
          items: [
            quote({
              status: "received",
              received_at: "2026-11-13T10:00:00.000Z",
              lines: [
                { line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 },
                { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 },
              ],
            }),
          ],
        },
      },
      [`POST ${BASE}/lines/validate`]: (body) => {
        const [id] = (body as { ids: string[] }).ids;
        return { data: { lines: [id === LINE_A ? line(VALIDATED) : line({ ...TEE, ...VALIDATED })] } };
      },
    });
    const retain = await screen.findByRole("button", { name: "Retenir ce devis (Négoce Alpha)" });
    expect(retain).toBeDisabled();
    expect(retain).toHaveAccessibleDescription(
      "Les lignes Coude 90° DN 50 et Té égal DN 50 ne sont pas validées : validez-les avant de retenir ce devis.",
    );

    await openStep(user, 1);
    await user.click(screen.getByRole("button", { name: "Valider la ligne 1" }));
    await openStep(user, 2);
    await waitFor(() =>
      expect(retain).toHaveAccessibleDescription("La ligne Té égal DN 50 n’est pas validée : validez-la avant de retenir ce devis."),
    );
    await openStep(user, 1);
    await user.click(screen.getByRole("button", { name: "Valider la ligne 2" }));
    await openStep(user, 2);

    await waitFor(() => expect(retain).toBeEnabled());
    expect(writes().map((call) => `${call.method} ${call.path}`)).toEqual([
      `POST ${BASE}/lines/validate`,
      `POST ${BASE}/lines/validate`,
    ]);
  });

  it("does not retain on a line reopened just before, when its turn comes (17)", async () => {
    let reopened!: () => void;
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${BASE}/orders`]: { data: { ready_line_ids: [], not_ready: [], ordered: [], orders: [], can_create: true } },
      [`GET ${QUOTES}`]: {
        data: {
          items: [
            quote({
              status: "received",
              received_at: "2026-11-13T10:00:00.000Z",
              lines: [
                { line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 },
                { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 },
              ],
            }),
          ],
        },
      },
      [`POST ${BASE}/lines/reopen`]: () =>
        new Promise<Reply>((resolve) => (reopened = () => resolve({ data: { lines: [line()] } }))),
      [`POST ${QUOTES}/${QUOTE_A}/retain`]: { status: 500, error: { code: "UNEXPECTED", message: "Ne devait pas être appelé." } },
    });
    const retain = await screen.findByRole("button", { name: "Retenir ce devis (Négoce Alpha)" });

    // The reopen is on its way: the line still reads validated, and the retain is queued behind it.
    await openStep(user, 1);
    await user.click(await screen.findByRole("button", { name: "Modifier la ligne 1" }));
    await openStep(user, 2);
    await user.click(retain);
    reopened();

    expect(
      await screen.findByText("Non enregistré : La ligne Coude 90° DN 50 n’est pas validée : validez-la avant de retenir ce devis."),
    ).toBeVisible();
    expect(writes().map((call) => `${call.method} ${call.path}`)).toEqual([`POST ${BASE}/lines/reopen`]);
    expect(retain).toBeDisabled();
  });

  it("says the server's sentence when it still refuses a retain for a line not validated (17)", async () => {
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: {
        data: {
          items: [
            quote({
              status: "received",
              received_at: "2026-11-13T10:00:00.000Z",
              lines: [
                { line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 },
                { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 },
              ],
            }),
          ],
        },
      },
      // Reopened from another tab meanwhile.
      [`POST ${QUOTES}/${QUOTE_A}/retain`]: {
        status: 422,
        error: {
          code: "MATERIAL_REQUEST_QUOTE_LINES_NOT_VALIDATED",
          message: "La ligne 2 n’est pas validée : validez-la avant de retenir ce devis.",
          details: { positions: [2], line_ids: [LINE_B] },
        },
      },
    });

    await user.click(await screen.findByRole("button", { name: "Retenir ce devis (Négoce Alpha)" }));

    expect(
      await screen.findByText("Non enregistré : La ligne 2 n’est pas validée : validez-la avant de retenir ce devis."),
    ).toBeVisible();
    expect(within(quoteCard("Négoce Alpha")).getByText(/ · reçu le [^·]+$/)).toBeVisible();
  });

  it("sends the price shown with a new lot after a refused save, and holds the retain until it is saved (18)", async () => {
    let stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      lines: [
        { line_id: LINE_A, unit_price_ht_cents: 1000, price_per: 1 },
        { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 },
      ],
    });
    let patches = 0;
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: (body) => {
        patches += 1;
        if (patches === 1) return { status: 503, error: { code: "UNAVAILABLE", message: "Le service est indisponible, réessayez." } };
        for (const price of (body as { lines: QuoteLine[] }).lines) {
          stored = { ...stored, lines: stored.lines.map((entry) => (entry.line_id === price.line_id ? price : entry)) };
        }
        return { data: { item: stored } };
      },
    });
    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });
    const retain = within(card).getByRole("button", { name: "Retenir ce devis (Négoce Alpha)" });
    const price = within(card).getByRole("textbox", { name: "Prix unitaire HT, ligne 1, Négoce Alpha" });
    const lot = within(card).getByRole("combobox", { name: "Prix donné pour, ligne 1, Négoce Alpha" });
    expect(retain).toBeEnabled();

    await user.clear(price);
    await user.type(price, "20,00");
    await user.tab();
    expect(await within(card).findByText("Non enregistré : Le service est indisponible, réessayez.")).toBeVisible();
    // The quote as the server holds it is read again (10 €); the field keeps the 20 € typed.
    await waitFor(() => expect(reads(QUOTES).length).toBeGreaterThan(1));
    expect(price).toHaveValue("20,00");
    expect(retain).toBeDisabled();

    await user.selectOptions(lot, "100");

    // The price shown goes with the lot, never the 10 € saved before.
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1].body).toEqual({ lines: [{ line_id: LINE_A, unit_price_ht_cents: 2000, price_per: 100 }] });
    await waitFor(() => expect(retain).toBeEnabled());
    expect(price).toHaveValue("20,00");
    expect(lot).toHaveValue("100");
    expect(within(card).queryByText(/^Non enregistré/)).not.toBeInTheDocument();
  });

  it("holds a lot change while the price shown cannot be read, and sends both once it is corrected (18)", async () => {
    let stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      lines: [
        { line_id: LINE_A, unit_price_ht_cents: 1000, price_per: 1 },
        { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 },
      ],
    });
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: (body) => {
        for (const price of (body as { lines: QuoteLine[] }).lines) {
          stored = { ...stored, lines: stored.lines.map((entry) => (entry.line_id === price.line_id ? price : entry)) };
        }
        return { data: { item: stored } };
      },
    });
    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });
    const retain = within(card).getByRole("button", { name: "Retenir ce devis (Négoce Alpha)" });
    const price = within(card).getByRole("textbox", { name: "Prix unitaire HT, ligne 1, Négoce Alpha" });

    await user.clear(price);
    await user.type(price, "20,0x");
    await user.selectOptions(within(card).getByRole("combobox", { name: "Prix donné pour, ligne 1, Négoce Alpha" }), "10");
    expect(writes()).toEqual([]);
    expect(retain).toHaveAccessibleDescription("Le prix de la ligne Coude 90° DN 50 n’est pas lisible.");

    await user.clear(price);
    await user.type(price, "20,00");
    await user.tab();
    await waitFor(() =>
      expect(writes()).toEqual([
        {
          method: "PATCH",
          path: `${QUOTES}/${QUOTE_A}`,
          body: { lines: [{ line_id: LINE_A, unit_price_ht_cents: 2000, price_per: 10 }] },
        },
      ]),
    );
    await waitFor(() => expect(retain).toBeEnabled());
  });

  it("sends a lot chosen while the price could not be read, when the price is corrected back to the saved one (18)", async () => {
    let stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      lines: [
        { line_id: LINE_A, unit_price_ht_cents: 1000, price_per: 1 },
        { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 },
      ],
    });
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: (body) => {
        for (const price of (body as { lines: QuoteLine[] }).lines) {
          stored = { ...stored, lines: stored.lines.map((entry) => (entry.line_id === price.line_id ? price : entry)) };
        }
        return { data: { item: stored } };
      },
    });
    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });
    const retain = within(card).getByRole("button", { name: "Retenir ce devis (Négoce Alpha)" });
    const price = within(card).getByRole("textbox", { name: "Prix unitaire HT, ligne 1, Négoce Alpha" });
    const lot = within(card).getByRole("combobox", { name: "Prix donné pour, ligne 1, Négoce Alpha" });

    await user.clear(price);
    await user.type(price, "10,0x");
    await user.selectOptions(lot, "100");
    await user.clear(price);
    await user.type(price, "10,00");
    await user.tab();
    await waitFor(() =>
      expect(writes()).toEqual([
        {
          method: "PATCH",
          path: `${QUOTES}/${QUOTE_A}`,
          body: { lines: [{ line_id: LINE_A, unit_price_ht_cents: 1000, price_per: 100 }] },
        },
      ]),
    );
    await waitFor(() => expect(retain).toBeEnabled());
    expect(lot).toHaveValue("100");
  });

  it("keeps a lot chosen while an earlier price save travels, and sends it with the corrected price (18)", async () => {
    let stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      lines: [
        { line_id: LINE_A, unit_price_ht_cents: 1000, price_per: 1 },
        { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 },
      ],
    });
    let releaseFirst: () => void = () => undefined;
    let patches = 0;
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: async (body) => {
        patches += 1;
        if (patches === 1) await new Promise<void>((resolve) => (releaseFirst = resolve));
        for (const price of (body as { lines: QuoteLine[] }).lines) {
          stored = { ...stored, lines: stored.lines.map((entry) => (entry.line_id === price.line_id ? price : entry)) };
        }
        return { data: { item: stored } };
      },
    });
    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });
    const price = within(card).getByRole("textbox", { name: "Prix unitaire HT, ligne 1, Négoce Alpha" });
    const lot = within(card).getByRole("combobox", { name: "Prix donné pour, ligne 1, Négoce Alpha" });

    await user.clear(price);
    await user.type(price, "20,00");
    await user.tab();
    await waitFor(() => expect(writes()).toHaveLength(1));
    await user.clear(price);
    await user.type(price, "30,0x");
    await user.selectOptions(lot, "100");
    releaseFirst();
    await waitFor(() => expect(within(card).getByRole("button", { name: "Retenir ce devis (Négoce Alpha)" })).toHaveAccessibleDescription(
      "Le prix de la ligne Coude 90° DN 50 n’est pas lisible.",
    ));
    expect(lot).toHaveValue("100");

    await user.clear(price);
    await user.type(price, "30,00");
    await user.tab();
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1].body).toEqual({ lines: [{ line_id: LINE_A, unit_price_ht_cents: 3000, price_per: 100 }] });
  });

  it("sends a lot chosen while a save travels when that save already wrote the corrected price (18)", async () => {
    let stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      lines: [
        { line_id: LINE_A, unit_price_ht_cents: 1000, price_per: 1 },
        { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 },
      ],
    });
    let releaseFirst: () => void = () => undefined;
    let patches = 0;
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: async (body) => {
        patches += 1;
        if (patches === 1) await new Promise<void>((resolve) => (releaseFirst = resolve));
        for (const price of (body as { lines: QuoteLine[] }).lines) {
          stored = { ...stored, lines: stored.lines.map((entry) => (entry.line_id === price.line_id ? price : entry)) };
        }
        return { data: { item: stored } };
      },
    });
    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });
    const price = within(card).getByRole("textbox", { name: "Prix unitaire HT, ligne 1, Négoce Alpha" });
    const lot = within(card).getByRole("combobox", { name: "Prix donné pour, ligne 1, Négoce Alpha" });

    // 20 € pour 1 travels; meanwhile the text is unreadable, « pour 100 » waits for it, and it is corrected to 20 €.
    await user.clear(price);
    await user.type(price, "20,00");
    await user.tab();
    await waitFor(() => expect(writes()).toHaveLength(1));
    await user.clear(price);
    await user.type(price, "20,0x");
    await user.selectOptions(lot, "100");
    await user.click(price);
    await user.clear(price);
    await user.type(price, "20,00");
    // The first save comes back with the very amount now shown: the lot chosen since is still to send.
    releaseFirst();
    await waitFor(() => expect(writes()).toHaveLength(1));
    await user.tab();
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1].body).toEqual({ lines: [{ line_id: LINE_A, unit_price_ht_cents: 2000, price_per: 100 }] });
    expect(lot).toHaveValue("100");
  });

  it("clears the refusal of a lot change once leaving the price field saves it (18)", async () => {
    let stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      lines: [
        { line_id: LINE_A, unit_price_ht_cents: 1000, price_per: 1 },
        { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 },
      ],
    });
    let patches = 0;
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: (body) => {
        patches += 1;
        if (patches === 1) return { status: 503, error: { code: "UNAVAILABLE", message: "Le service est indisponible, réessayez." } };
        for (const price of (body as { lines: QuoteLine[] }).lines) {
          stored = { ...stored, lines: stored.lines.map((entry) => (entry.line_id === price.line_id ? price : entry)) };
        }
        return { data: { item: stored } };
      },
    });
    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });
    const price = within(card).getByRole("textbox", { name: "Prix unitaire HT, ligne 1, Négoce Alpha" });
    const lot = within(card).getByRole("combobox", { name: "Prix donné pour, ligne 1, Négoce Alpha" });

    await user.selectOptions(lot, "100");
    expect(await within(card).findByText("Non enregistré : Le service est indisponible, réessayez.")).toBeVisible();

    // Leaving the price field, untouched, sends the lot again; once saved, the refusal is gone.
    await user.click(price);
    await user.tab();
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1].body).toEqual({ lines: [{ line_id: LINE_A, unit_price_ht_cents: 1000, price_per: 100 }] });
    await waitFor(() => expect(within(card).queryByText(/^Non enregistré/)).not.toBeInTheDocument());
    expect(lot).toHaveValue("100");
  });

  it("gives back the saved lot with the saved price when an unreadable price is abandoned with Escape (18)", async () => {
    let stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      lines: [
        { line_id: LINE_A, unit_price_ht_cents: 1000, price_per: 1 },
        { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 },
      ],
    });
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: (body) => {
        for (const price of (body as { lines: QuoteLine[] }).lines) {
          stored = { ...stored, lines: stored.lines.map((entry) => (entry.line_id === price.line_id ? price : entry)) };
        }
        return { data: { item: stored } };
      },
    });
    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });
    const retain = within(card).getByRole("button", { name: "Retenir ce devis (Négoce Alpha)" });
    const price = within(card).getByRole("textbox", { name: "Prix unitaire HT, ligne 1, Négoce Alpha" });
    const lot = within(card).getByRole("combobox", { name: "Prix donné pour, ligne 1, Négoce Alpha" });

    await user.clear(price);
    await user.type(price, "10,0x");
    await user.selectOptions(lot, "100");
    await user.click(price);
    await user.keyboard("{Escape}");
    expect(price).toHaveValue("10,00");
    expect(lot).toHaveValue("1");
    await waitFor(() => expect(retain).toBeEnabled());
    await user.tab();
    expect(writes()).toEqual([]);
  });

  it("saves a typed price in cents, keeps one the server refuses, and sends nothing unreadable (6, 7)", async () => {
    let stored = quote({ status: "received", received_at: "2026-11-13T10:00:00.000Z" });
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(), line(TEE)] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: (body) => {
        const [price] = (body as { lines: QuoteLine[] }).lines;
        if (price.line_id === LINE_B) {
          return { status: 503, error: { code: "UNAVAILABLE", message: "Le service est indisponible, réessayez." } };
        }
        stored = { ...stored, lines: stored.lines.map((entry) => (entry.line_id === price.line_id ? price : entry)) };
        return { data: { item: stored } };
      },
    });
    const retain = await screen.findByRole("button", { name: "Retenir ce devis (Négoce Alpha)" });
    const first = screen.getByRole("textbox", { name: "Prix unitaire HT, ligne 1, Négoce Alpha" });
    const second = screen.getByRole("textbox", { name: "Prix unitaire HT, ligne 2, Négoce Alpha" });

    await user.type(first, "12,50");
    await user.tab();
    await waitFor(() =>
      expect(writes()).toEqual([
        { method: "PATCH", path: `${QUOTES}/${QUOTE_A}`, body: { lines: [{ line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 }] } },
      ]),
    );
    expect(first).toHaveValue("12,50");
    expect(await within(quoteCard("Négoce Alpha")).findByText(`${euros(25000)} HT`)).toBeVisible();

    await user.type(second, "8,30");
    await user.tab();
    expect(await screen.findByText("Non enregistré : Le service est indisponible, réessayez.")).toBeVisible();
    // What was typed stays, and the quote cannot be retained on another price than the one shown.
    expect(second).toHaveValue("8,30");
    expect(retain).toBeDisabled();
    expect(retain).toHaveAccessibleDescription(
      "Un prix saisi sur ce devis n’est pas enregistré : corrigez-le, ou appuyez sur Échap pour revenir au prix enregistré.",
    );

    // Escape gives back the saved price: the quote then only lacks that line's price.
    await user.click(second);
    await user.keyboard("{Escape}");
    expect(second).toHaveValue("");
    expect(retain).toHaveAccessibleDescription("Pour retenir ce devis, saisissez le prix de chaque ligne (il en manque 1).");

    const before = writes().length;
    await user.type(second, "8,305");
    await user.tab();
    expect(
      screen.getByText("Non enregistré : Montant illisible : en euros, avec une virgule et deux décimales au plus (12,50)."),
    ).toBeVisible();
    expect(writes()).toHaveLength(before);
  });

  it("offers « Retenir ce devis » once the quote is received and every line priced, and says why until then (7)", async () => {
    let stored = quote({ lines: [{ line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 }, { line_id: LINE_B, unit_price_ht_cents: null, price_per: 1 }] });
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: (body) => {
        const patch = body as { received?: true; lines?: QuoteLine[] };
        if (patch.received) stored = { ...stored, status: "received", received_at: "2026-11-13T10:00:00.000Z" };
        for (const price of patch.lines ?? []) {
          stored = { ...stored, lines: stored.lines.map((entry) => (entry.line_id === price.line_id ? price : entry)) };
        }
        return { data: { item: stored } };
      },
    });

    const retain = await screen.findByRole("button", { name: "Retenir ce devis (Négoce Alpha)" });
    expect(retain).toBeDisabled();
    expect(retain).toHaveAccessibleDescription(
      "Pour retenir ce devis, marquez-le reçu et saisissez le prix de chaque ligne (il en manque 1).",
    );

    await user.click(screen.getByRole("button", { name: "Marquer reçu le devis Négoce Alpha" }));
    expect(await within(quoteCard("Négoce Alpha")).findByText("Demandé le 12/11/2026 · reçu le 13/11/2026")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Marquer reçu le devis Négoce Alpha" })).not.toBeInTheDocument();
    expect(retain).toHaveAccessibleDescription("Pour retenir ce devis, saisissez le prix de chaque ligne (il en manque 1).");

    await user.type(screen.getByRole("textbox", { name: "Prix unitaire HT, ligne 2, Négoce Alpha" }), "4");
    await user.tab();

    await waitFor(() => expect(retain).toBeEnabled());
    expect(retain).not.toHaveAccessibleDescription();
    expect(writes()).toEqual([
      { method: "PATCH", path: `${QUOTES}/${QUOTE_A}`, body: { received: true } },
      { method: "PATCH", path: `${QUOTES}/${QUOTE_A}`, body: { lines: [{ line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 }] } },
    ]);
    expect(screen.getByText("Total des lignes :").closest("p")?.textContent?.replace(/\s/g, " ")).toBe(`Total des lignes : ${euros(20 * 1250 + 4 * 400)} HT`);
  });

  it("retaining a competitor prices the lines from the server's answer and shows the other quote closed, read-only (8, 9)", async () => {
    const alpha = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      lines: [{ line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 }, { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 }],
    });
    const beta = quote({
      id: QUOTE_B,
      supplier_id: BETA,
      supplier_name: "Comptoir Bêta",
      with_references: false,
      status: "received",
      received_at: "2026-11-13T11:00:00.000Z",
      // The tees are priced for 100: 3,80 € les 100.
      lines: [{ line_id: LINE_A, unit_price_ht_cents: 1100, price_per: 1 }, { line_id: LINE_B, unit_price_ht_cents: 380, price_per: 100 }],
    });
    const retainedAt = "2026-11-14T08:00:00.000Z";
    let items = [alpha, beta];
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items } }),
      [`POST ${QUOTES}/${QUOTE_B}/retain`]: () => {
        items = [
          { ...alpha, status: "closed", closed_at: retainedAt },
          { ...beta, status: "retained", retained_at: retainedAt },
        ];
        return {
          data: {
            item: items[1],
            lines: [
              line({ ...VALIDATED, supplier_id: BETA, unit_price_ht_cents: 1100, price_quote_id: QUOTE_B }),
              line({ ...TEE, ...VALIDATED, supplier_id: BETA, unit_price_ht_cents: 380, price_per: 100, price_quote_id: QUOTE_B }),
            ],
            closed_quote_ids: [QUOTE_A],
          },
        };
      },
    });

    await selectQuote(user, "Comptoir Bêta");
    const competitor = await screen.findByRole("article", { name: "Devis Comptoir Bêta" });
    // 4 tees at 3,80 € les 100 are 0,152 €: 0,15 €.
    expect(within(competitor).getByText("Total des lignes :").closest("p")?.textContent?.replace(/\s/g, " ")).toBe(`Total des lignes : ${euros(20 * 1100 + 15)} HT`);
    expect(within(competitor).getByRole("combobox", { name: "Prix donné pour, ligne 2, Comptoir Bêta" })).toHaveValue("100");
    await user.click(screen.getByRole("button", { name: "Retenir ce devis (Comptoir Bêta)" }));

    expect(await within(quoteCard("Comptoir Bêta")).findByText(/ · retenu le \d/)).toBeVisible();
    expect(within(quoteCard("Comptoir Bêta")).getByText(`${euros(380)} les 100`)).toBeVisible();
    expect(writes()).toEqual([{ method: "POST", path: `${QUOTES}/${QUOTE_B}/retain`, body: null }]);
    // The lines are bought from the retained quote's supplier, at its prices, and that supplier no longer changes.
    await openStep(user, 1);
    await user.click(screen.getByRole("button", { name: "Afficher les détails de la ligne 1" }));
    const firstDetails = screen.getByRole("complementary", { name: "Détails de la ligne 1" });
    expect(within(firstDetails).getByText("Prix unitaire HT (devis retenu)")).toBeVisible();
    expect(within(firstDetails).getByText(euros(1100))).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Afficher les détails de la ligne 2" }));
    const secondDetails = screen.getByRole("complementary", { name: "Détails de la ligne 2" });
    expect(within(secondDetails).getByText("Prix unitaire HT (devis retenu)")).toBeVisible();
    expect(within(secondDetails).getByText(`${euros(380)} les 100`)).toBeVisible();
    expect(screen.queryByLabelText("Fournisseur, ligne 1")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Fournisseur, ligne 2")).not.toBeInTheDocument();
    await openStep(user, 2);
    expect(within(quoteCard("Comptoir Bêta")).getByText(/ · retenu le \d/)).toBeVisible();
    // Bought lines are not asked again.
    expect(screen.queryByRole("textbox", { name: "Message pour Comptoir Bêta" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Négoce Alpha" })).not.toBeInTheDocument();

    // The competitor is closed, readable and read-only: its prices are shown, nothing writes.
    await selectQuote(user, "Négoce Alpha");
    const closed = quoteCard("Négoce Alpha");
    expect(within(closed).getByText(/ · clos le \d/)).toBeVisible();
    expect(within(closed).getByText(euros(1250))).toBeVisible();
    expect(within(closed).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(closed).queryByRole("button", { name: /Retenir|Clore|Marquer|Joindre/ })).not.toBeInTheDocument();
    expect(closed.querySelector('input[type="file"]')).toBeNull();
    await waitFor(() => expect(within(closed).getByText("Demandé le 12/11/2026 · reçu le 13/11/2026 · clos le 14/11/2026")).toBeVisible());
  });

  it("shows the gap between the quote's amount and its lines, and retains it only once the office accounts for it (19)", async () => {
    const stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      amount_ht_cents: 20 * 1250 + 4 * 400 + 300,
      lines: [{ line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 }, { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 }],
    });
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`POST ${QUOTES}/${QUOTE_A}/retain`]: () => ({
        data: { item: { ...stored, status: "retained", retained_at: "2026-11-14T08:00:00.000Z" }, lines: [], closed_quote_ids: [] },
      }),
    });

    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });
    expect(within(card).getByText(
      `Écart de ${euros(300)} entre le montant du devis (${euros(26900)} HT) et le total des lignes (${euros(26600)} HT).`,
    )).toBeVisible();
    await user.click(within(card).getByRole("button", { name: "Retenir ce devis (Négoce Alpha)" }));
    expect(writes()).toEqual([]);
    await user.click(within(card).getByRole("button", { name: "Retenir avec cet écart (Négoce Alpha)" }));
    await waitFor(() => expect(writes()).toEqual([{ method: "POST", path: `${QUOTES}/${QUOTE_A}/retain`, body: null }]));
  });

  it("counts the gap as shipping in one gesture, totals lines + shipping - discount, and blocks a discount too large (19b)", async () => {
    let stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      amount_ht_cents: 20 * 1250 + 4 * 400 + 3391,
      lines: [{ line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 }, { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 }],
    });
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: (body) => {
        stored = { ...stored, ...(body as Partial<Quote>) };
        return { data: { item: stored } };
      },
    });
    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });
    expect(within(card).getByText(`+${euros(3391)} d’écart`)).toBeVisible();

    await user.click(within(card).getByRole("button", { name: `Compter ${formatEUR(3391)} en port` }));
    await waitFor(() => expect(writes()).toEqual([{ method: "PATCH", path: `${QUOTES}/${QUOTE_A}`, body: { shipping_ht_cents: 3391 } }]));
    const row = (label: string) => within(card).getByText(label).closest("p")?.textContent?.replace(/\s/g, " ");
    await waitFor(() => expect(row("Port :")).toBe(`Port : +${euros(3391)} HT`));
    expect(row("Total du devis :")).toBe(`Total du devis : ${euros(26600 + 3391)} HT`);
    expect(within(card).queryByText(/d’écart$/)).not.toBeInTheDocument();
    expect(within(card).queryByText(/^Écart de/)).not.toBeInTheDocument();

    // A discount above the lines and the shipping: the order would total less than zero.
    const discount = within(card).getByRole("textbox", { name: "Remise HT, devis Négoce Alpha" });
    await user.type(discount, "300");
    await user.tab();
    await waitFor(() => expect(row("Remise :")).toBe(`Remise : −${euros(30000)} HT`));
    expect(within(card).getByRole("button", { name: "Retenir ce devis (Négoce Alpha)" })).toBeDisabled();
    expect(within(card).getByText("Pour retenir ce devis, sa remise ne doit pas dépasser ses lignes et son port.")).toBeVisible();
  });

  it("holds the retain while a shipping or discount shown is not saved, until it is saved or given up (19c)", async () => {
    let stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      lines: [{ line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 }, { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 }],
    });
    let refuse = true;
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`PATCH ${QUOTES}/${QUOTE_A}`]: (body) => {
        if (refuse) return { status: 503, error: { code: "SERVICE_UNAVAILABLE", message: "Service indisponible." } };
        stored = { ...stored, ...(body as Partial<Quote>) };
        return { data: { item: stored } };
      },
    });
    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });
    const retain = within(card).getByRole("button", { name: "Retenir ce devis (Négoce Alpha)" });
    const held = "Le port ou la remise saisi sur ce devis n’est pas enregistré : corrigez-le, ou appuyez sur Échap pour revenir au montant enregistré.";
    expect(retain).toBeEnabled();

    // Refused: the amount stays typed with the reason, and the quote is not retained on the saved (empty) shipping.
    const shippingField = within(card).getByRole("textbox", { name: "Port HT, devis Négoce Alpha" });
    await user.type(shippingField, "33,91");
    await user.tab();
    await waitFor(() => expect(retain).toBeDisabled());
    expect(within(card).getByText(held)).toBeVisible();
    expect(shippingField).toHaveValue("33,91");

    // Saved at the next try: the retain is free again.
    refuse = false;
    await user.clear(shippingField);
    await user.type(shippingField, "33,91");
    await user.tab();
    await waitFor(() => expect(retain).toBeEnabled());
    expect(stored.shipping_ht_cents).toBe(3391);

    // Text that cannot be read holds it too, until Escape gives the saved amount back.
    const discountField = within(card).getByRole("textbox", { name: "Remise HT, devis Négoce Alpha" });
    await user.type(discountField, "1,234");
    await waitFor(() => expect(retain).toBeDisabled());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(retain).toBeEnabled());
    expect(discountField).toHaveValue("");
    expect(writes().filter((call) => call.method === "POST")).toEqual([]);
  });

  it("retains in one click a quote whose amount matches its lines, or gives none", async () => {
    const stored = quote({
      status: "received",
      received_at: "2026-11-13T10:00:00.000Z",
      amount_ht_cents: 20 * 1250 + 4 * 400,
      lines: [{ line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 }, { line_id: LINE_B, unit_price_ht_cents: 400, price_per: 1 }],
    });
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(VALIDATED), line({ ...TEE, ...VALIDATED })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: () => ({ data: { items: [stored] } }),
      [`POST ${QUOTES}/${QUOTE_A}/retain`]: () => ({
        data: { item: { ...stored, status: "retained", retained_at: "2026-11-14T08:00:00.000Z" }, lines: [], closed_quote_ids: [] },
      }),
    });
    const card = await screen.findByRole("article", { name: "Devis Négoce Alpha" });
    expect(within(card).queryByText(/^Écart de/)).not.toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Retenir ce devis (Négoce Alpha)" }));
    await waitFor(() => expect(writes()).toEqual([{ method: "POST", path: `${QUOTES}/${QUOTE_A}/retain`, body: null }]));
  });

  it("closes a quote only after a confirmation, and it stays readable (9)", async () => {
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(), line(TEE)] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: { data: { items: [quote()] } },
      [`POST ${QUOTES}/${QUOTE_A}/close`]: { data: { item: quote({ status: "closed", closed_at: "2026-11-13T10:00:00.000Z" }) } },
    });

    await user.click(await screen.findByRole("button", { name: "Clore le devis Négoce Alpha" }));
    expect(writes()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Confirmer la clôture du devis Négoce Alpha" }));

    expect(await within(quoteCard("Négoce Alpha")).findByText(/ · clos le \d/)).toBeVisible();
    expect(writes()).toEqual([{ method: "POST", path: `${QUOTES}/${QUOTE_A}/close`, body: null }]);
    expect(within(quoteCard("Négoce Alpha")).queryByRole("textbox")).not.toBeInTheDocument();
    // Closed, Alpha may be asked again.
    expect(screen.getByRole("button", { name: "Consultation envoyée à Négoce Alpha" })).toBeEnabled();
  });

  it("shows a reader the groups and the quotes, with nothing that writes or copies (10)", async () => {
    const lines = [
      line(),
      line({ ...TEE }),
      line({ id: LINE_C, position: 3, supplier_id: null, product_type: "Bride plate", product_id: null, product_match: null }),
    ];
    await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines, canWrite: false }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: {
        data: { items: [quote({ status: "received", received_at: "2026-11-13T10:00:00.000Z", lines: [{ line_id: LINE_A, unit_price_ht_cents: 1250, price_per: 1 }, { line_id: LINE_B, unit_price_ht_cents: null, price_per: 1 }], files: [pdfFile()] })] },
      },
    });

    const section = screen.getByRole("region", { name: "Dossier fournisseur" });
    const card = await within(section).findByRole("article", { name: "Devis Négoce Alpha" });
    const group = within(section).getByRole("group", { name: "Négoce Alpha" });
    expect(within(group).getByText("Coude 90° DN 50")).toBeVisible();
    expect(within(group).getByText("Té égal DN 50")).toBeVisible();
    expect(within(section).getByText("Sans fournisseur :")).toBeVisible();
    expect(within(card).getByText(euros(1250))).toBeVisible();
    expect(within(card).getByRole("link", { name: "devis-alpha.pdf" })).toBeVisible();
    expect(within(section).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(section).queryByRole("checkbox")).not.toBeInTheDocument();
    // The one button of the card unfolds the message that was sent: it reads, it writes nothing.
    expect(within(card).queryAllByRole("button").map((button) => button.textContent)).toEqual(["Message envoyé"]);
    expect(within(group).queryAllByRole("button")).toEqual([]);
    expect(within(section).queryAllByRole("button").map((button) => button.getAttribute("aria-label") || button.textContent?.trim()).sort()).toEqual([
      "Consulter le devis Négoce Alpha du 12/11/2026 (Reçu)",
      "Message envoyé",
    ].sort());
    expect(section.querySelector('input[type="file"]')).toBeNull();
    expect(writes()).toEqual([]);
  });

  it("attaches the supplier's PDF to its quote, never among the originals, and opens it (11)", async () => {
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line(), line(TEE)] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: { data: { items: [quote()] } },
      [`POST ${BASE}/files`]: {
        status: 201,
        data: {
          uploads: [
            {
              file: { id: FILE_PDF, file_name: "devis-alpha.pdf", mime_type: "application/pdf", byte_size: PDF.length },
              path: "tenant/demande/devis/devis-alpha.pdf",
              token: "jeton-devis",
            },
          ],
        },
      },
      [`POST ${BASE}/files/complete`]: { data: { files: [pdfFile()] } },
    });
    const pdf = new File([PDF], "devis-alpha.pdf", { type: "application/pdf" });

    await user.upload(await screen.findByLabelText("Pièces à joindre au devis Négoce Alpha"), pdf);

    const link = await within(quoteCard("Négoce Alpha")).findByRole("link", { name: "devis-alpha.pdf" });
    expect(link).toHaveAttribute("href", `${BASE}/files/${FILE_PDF}`);
    // The server answers the bytes as an attachment: the link downloads them under their own name.
    expect(link).toHaveAttribute("download", "devis-alpha.pdf");
    expect(within(quoteCard("Négoce Alpha")).getByText("PDF, 1 Ko")).toBeVisible();
    expect(writes()).toEqual([
      {
        method: "POST",
        path: `${BASE}/files`,
        body: { quote_id: QUOTE_A, files: [{ name: "devis-alpha.pdf", mime_type: "application/pdf", byte_size: PDF.length }] },
      },
      { method: "POST", path: `${BASE}/files/complete`, body: { ids: [FILE_PDF] } },
    ]);
    expect(uploadToSignedUrlMock.mock.calls).toEqual([
      ["tenant/demande/devis/devis-alpha.pdf", "jeton-devis", pdf, { contentType: "application/pdf" }],
    ]);
    // The original is read at the lines step, in its dialog: the quote's PDF is not among its photos.
    await openStep(user, 1);
    await user.click(screen.getByRole("button", { name: "Voir l’original" }));
    const original = await screen.findByRole("dialog", { name: "Original de la demande" });
    expect(within(original).getByRole("button", { name: "Joindre des fichiers" })).toBeVisible();
    expect(within(original).queryByText(/devis-alpha/)).not.toBeInTheDocument();
  });
});

describe("the member's message template and the retouch before copying (TI-691)", () => {
  beforeEach(() => {
    storageFromMock.mockReset();
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", window.location.pathname);
    vi.unstubAllGlobals();
  });

  const PERSONAL = {
    message_template: "Bonjour {fournisseur},\n{lignes}\n{livraison}",
    line_template: "{ligne}. {quantité} {désignation}[ (réf. {référence})]",
  };

  function created(body: unknown) {
    const input = body as { supplier_id: string; line_ids: string[]; with_references: boolean; message: string };
    return {
      status: 201,
      data: {
        item: quote({
          id: input.supplier_id === ALPHA ? QUOTE_A : input.supplier_id === BETA ? QUOTE_B : QUOTE_G,
          supplier_id: input.supplier_id,
          supplier_name: SUPPLIERS.find((entry) => entry.id === input.supplier_id)!.name,
          with_references: input.with_references,
          message: input.message,
          lines: input.line_ids.map((line_id) => ({ line_id, unit_price_ht_cents: null, price_per: 1 })),
        }),
      },
    };
  }

  it("follows the member's template, and copies and records a retouch exactly as shown (20, 21)", async () => {
    const user = await openEditor({
      [TEMPLATES]: { data: { personal: PERSONAL, company: { message_template: "Société {lignes}", line_template: "{désignation}" }, can_edit_company: false, available: true } },
      [`GET ${BASE}`]: { data: detail({ lines: [line(), line(TEE)], request: { delivery_place: "site" } }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471", [LINE_B]: null }),
      [`GET ${QUOTES}`]: { data: { items: [] } },
      [`POST ${QUOTES}`]: created,
    });
    const generated = ["Bonjour Négoce Alpha,", "1. 20 u Coude 90°, DN 50, Inox 316L (réf. NA-4471)", "2. 4 u Té égal, DN 50, Inox 316L", "Livraison : chantier"].join("\n");
    const message = await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });
    expect(message).toHaveValue(generated);
    expect(screen.getByRole("link", { name: /^Modifier mon modèle/ })).toHaveAttribute("href", "/dashboard/profile#message-consultation");
    expect(screen.queryByRole("button", { name: "Rétablir le texte généré" })).not.toBeInTheDocument();

    await user.type(message, "\nÀ livrer avant vendredi 🙏");
    const retouched = `${generated}\nÀ livrer avant vendredi 🙏`;
    expect(message).toHaveValue(retouched);
    await user.click(screen.getByRole("button", { name: "Copier le message pour Négoce Alpha" }));
    expect(await navigator.clipboard.readText()).toBe(retouched);
    await user.click(screen.getByRole("button", { name: "Rétablir le texte généré" }));
    expect(message).toHaveValue(generated);
    await user.type(message, "\nMerci !");
    await user.click(screen.getByRole("button", { name: "Consultation envoyée à Négoce Alpha" }));
    await screen.findByText("Envoyée le 12/11");
    expect(writes()).toEqual([
      { method: "POST", path: QUOTES, body: { supplier_id: ALPHA, line_ids: [LINE_A, LINE_B], with_references: true, message: `${generated}\nMerci !` } },
    ]);
  });

  it("writes each competitor's own message, and keeps a retouch to its competitor (20, 24)", async () => {
    const user = await openEditor({
      [TEMPLATES]: { data: { personal: null, company: { message_template: "Bonjour {fournisseur} :\n{lignes}", line_template: "- {quantité} {désignation}[ réf. {référence}]" }, can_edit_company: false, available: true } },
      [`GET ${BASE}`]: { data: detail({ lines: [line({ reference: "471205" })] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471" }),
      [`GET ${QUOTES}`]: { data: { items: [] } },
      [`POST ${QUOTES}`]: created,
    });
    expect(await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" })).toHaveValue("Bonjour Négoce Alpha :\n- 20 u Coude 90°, DN 50, Inox 316L réf. NA-4471");
    await addCompetitor(user, "Comptoir Bêta");
    await addCompetitor(user, "Dépôt Gamma");
    const gamma = screen.getByRole("textbox", { name: "Message pour Dépôt Gamma" });
    expect(gamma).toHaveValue("Bonjour Dépôt Gamma :\n- 20 u Coude 90°, DN 50, Inox 316L");
    await user.click(recipient("Comptoir Bêta"));
    const beta = screen.getByRole("textbox", { name: "Message pour Comptoir Bêta" });
    expect(beta).toHaveValue("Bonjour Comptoir Bêta :\n- 20 u Coude 90°, DN 50, Inox 316L");

    // A retouch names the technician's reference: said, not blocked; Gamma's text is not touched.
    await user.type(beta, " (comme le 471205 et na-4471)");
    const warning = screen.getByText(/Ce message cite une référence connue \(471205, NA-4471\)/);
    expect(warning).toBeVisible();
    expect(gamma).toHaveValue("Bonjour Dépôt Gamma :\n- 20 u Coude 90°, DN 50, Inox 316L");
    expect(screen.getAllByText(/cite une référence connue/)).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Copier le message pour Comptoir Bêta" }));
    expect(await navigator.clipboard.readText()).toBe("Bonjour Comptoir Bêta :\n- 20 u Coude 90°, DN 50, Inox 316L (comme le 471205 et na-4471)");
    await user.click(screen.getByRole("button", { name: "Consultation envoyée à Comptoir Bêta" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toMatchObject({
      supplier_id: BETA,
      with_references: false,
      message: "Bonjour Comptoir Bêta :\n- 20 u Coude 90°, DN 50, Inox 316L (comme le 471205 et na-4471)",
    });
  });

  it("writes the usual packagings of a line's article where the template asks for {conditionnement} (29)", async () => {
    const user = await openEditor({
      [TEMPLATES]: { data: { personal: { message_template: "Bonjour {fournisseur},\n{lignes}", line_template: "{ligne}. {quantité} {désignation}[ ({conditionnement})]" }, company: null, can_edit_company: false, available: true } },
      [`GET ${BASE}`]: { data: detail({ lines: [line(), line(TEE)], firstArticle: { usual_packaging: { label: "Carton", quantity: 10, unit: "u" } } }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: null, [LINE_B]: null }),
      [`GET ${QUOTES}`]: { data: { items: [] } },
    });
    expect(await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" })).toHaveValue(
      ["Bonjour Négoce Alpha,", "1. 20 u Coude 90°, DN 50, Inox 316L (2 cartons de 10 u)", "2. 4 u Té égal, DN 50, Inox 316L"].join("\n"),
    );
    await user.click(screen.getByRole("button", { name: "Mettre en concurrence les lignes de Négoce Alpha" }));
    await addCompetitor(user, "Comptoir Bêta");
    expect(screen.getByRole("textbox", { name: "Message pour Comptoir Bêta" })).toHaveValue(
      ["Bonjour Comptoir Bêta,", "1. 20 u Coude 90°, DN 50, Inox 316L (2 cartons de 10 u)", "2. 4 u Té égal, DN 50, Inox 316L"].join("\n"),
    );
  });

  it("refuses to copy or record an empty text and says why; the generated text comes back (21, 22)", async () => {
    const user = await openEditor({
      [`GET ${BASE}`]: { data: detail({ lines: [line()] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471" }),
      [`GET ${QUOTES}`]: { data: { items: [] } },
    });
    const message = await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });
    const generated = (message as HTMLTextAreaElement).value;
    await user.clear(message);
    await user.type(message, "   ");
    expect(screen.getByText("Le message est vide : écrivez-le ou rétablissez le texte généré.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Copier le message pour Négoce Alpha" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Consultation envoyée à Négoce Alpha" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Rétablir le texte généré" }));
    expect(message).toHaveValue(generated);
    expect(screen.getByRole("button", { name: "Consultation envoyée à Négoce Alpha" })).toBeEnabled();
    expect(writes()).toEqual([]);
  });

  it("says that the template cannot be read and offers no message in its place (25)", async () => {
    let fail = true;
    const user = await openEditor({
      [TEMPLATES]: () => (fail ? { status: 500, error: { code: "INTERNAL", message: "Erreur interne." } } : { data: { personal: PERSONAL, company: null, can_edit_company: false, available: true } }),
      [`GET ${BASE}`]: { data: detail({ lines: [line()] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471" }),
      [`GET ${QUOTES}`]: { data: { items: [] } },
    });
    expect(await screen.findByText(/Votre modèle de message n’a pas pu être lu/)).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message pour Négoce Alpha" })).not.toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Relire le modèle de message" }));
    expect(await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" })).toHaveValue("Bonjour Négoce Alpha,\n1. 20 u Coude 90°, DN 50, Inox 316L (réf. NA-4471)");
  });
});

describe("the message block of one supplier (TI-691)", () => {
  afterEach(() => cleanup());
  const free = { sent: null, busyElsewhere: false, unread: null };

  it("keeps a retouch when the generated text changes, and says so with the way back (23)", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => ({ ok: true as const }));
    const { rerender } = render(<ConsultationMessageBlock supplierName="Négoce Alpha" message={"Bonjour\n- 2 u Coude"} consultation={free} onSend={onSend} />);
    const message = screen.getByRole("textbox", { name: "Message pour Négoce Alpha" });
    await user.type(message, " svp");
    expect(screen.queryByText(/ont changé depuis votre retouche/)).not.toBeInTheDocument();
    rerender(<ConsultationMessageBlock supplierName="Négoce Alpha" message={"Bonjour\n- 2 u Coude\n- 4 u Té"} consultation={free} onSend={onSend} />);
    expect(message).toHaveValue("Bonjour\n- 2 u Coude svp");
    expect(screen.getByText(/ont changé depuis votre retouche/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Consultation envoyée à Négoce Alpha" }));
    expect(onSend).toHaveBeenCalledWith("Bonjour\n- 2 u Coude svp");
    await user.click(screen.getByRole("button", { name: "Rétablir le texte généré" }));
    expect(message).toHaveValue("Bonjour\n- 2 u Coude\n- 4 u Té");
    expect(screen.queryByText(/ont changé depuis votre retouche/)).not.toBeInTheDocument();
  });

  it("shows a text over the recorded bound whole, says it, and offers neither copy nor record (22)", () => {
    const long = `${"x".repeat(MATERIAL_REQUEST_QUOTE_MESSAGE_MAX)}y`;
    render(<ConsultationMessageBlock supplierName="Négoce Alpha" message={long} consultation={free} onSend={vi.fn()} />);
    expect((screen.getByRole("textbox", { name: "Message pour Négoce Alpha" }) as HTMLTextAreaElement).value).toHaveLength(long.length);
    expect(screen.getByText(/Le message dépasse 262 144 caractères/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Copier le message pour Négoce Alpha" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Consultation envoyée à Négoce Alpha" })).toBeDisabled();
  });
});

describe("review of PR #463 (TI-691)", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", window.location.pathname);
    vi.unstubAllGlobals();
  });

  it("writes today's message where the templates are not installed yet (26)", async () => {
    await openEditor({
      [TEMPLATES]: { data: { personal: null, company: null, can_edit_company: false, available: false } },
      [`GET ${BASE}`]: { data: detail({ lines: [line()] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471" }),
      [`GET ${QUOTES}`]: { data: { items: [] } },
    });
    expect(await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" })).toHaveValue(
      "Bonjour, pouvez-vous me faire un prix pour l’affaire Résidence des Tilleuls :\n- 20 u x Coude 90°, DN 50, Inox 316L (réf. NA-4471)\nMerci !",
    );
    expect(screen.queryByText(/n’a pas pu être lu/)).not.toBeInTheDocument();
  });

  it("opens « Modifier mon modèle » in a new tab, keeping the retouches (27)", () => {
    render(<ConsultationMessageBlock supplierName="Négoce Alpha" message="Bonjour" consultation={{ sent: null, busyElsewhere: false, unread: null }} onSend={vi.fn()} />);
    const link = screen.getByRole("link", { name: /Modifier mon modèle/ });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toMatch(/noopener/);
  });

  it("ties the competition warning to its text and finds a retyped reference (28)", async () => {
    const user = userEvent.setup();
    render(<ConsultationMessageBlock supplierName="Comptoir Bêta" message="Bonjour" knownReferences={["NA-4471"]} consultation={{ sent: null, busyElsewhere: false, unread: null }} onSend={vi.fn()} />);
    const message = screen.getByRole("textbox", { name: "Message pour Comptoir Bêta" });
    await user.type(message, " (comme le na 4471)");
    const warning = screen.getByText(/cite une référence connue \(NA-4471\)/);
    expect(message.getAttribute("aria-describedby")?.split(" ")).toContain(warning.id);
  });
});

/**
 * TI-691, the owner's request of 2026-11-22 (mockup B « Liste des fournisseurs + message »): inside a supplier group,
 * the recipients are listed beside the selected one's message, and a supplier the list does not hold can be created
 * from the competition's search. Failure modes:
 * 29. a recipient's status is said by its colour only, or another recipient's status is shown on its card;
 * 30. switching cards loses a retouch, or carries it to another recipient's message;
 * 31. a supplier added to the competition is not the one selected, or the focus is lost (after adding or removing);
 * 32. a supplier created from the search is not created by its name through the catalogue's route, is not put in
 *     competition, or a refusal is silent or drops the typed name; a member who may not add to the catalogue is
 *     offered the creation; a name the list already holds (the usual supplier's) is created again;
 * 33. the list cannot be walked with the arrow keys, or is not exposed as tabs tied to their message.
 */
describe("the recipients beside their message, and a supplier created to compete (TI-691)", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", window.location.pathname);
    vi.unstubAllGlobals();
  });

  const DELTA = "f4f4f4f4-f4f4-4f4f-8f4f-f4f4f4f4f4f4";
  const COMPETITION = "Bonjour, pouvez-vous me faire un prix pour l’affaire Résidence des Tilleuls :\n- 20 u x Coude 90°, DN 50, Inox 316L\nMerci !";
  const USUAL = "Bonjour, pouvez-vous me faire un prix pour l’affaire Résidence des Tilleuls :\n- 20 u x Coude 90°, DN 50, Inox 316L (réf. NA-4471)\nMerci !";

  function routes(extra: Record<string, Route> = {}): Record<string, Route> {
    return {
      [`GET ${BASE}`]: { data: detail({ lines: [line()] }) },
      [`GET ${PROPOSALS}`]: references({ [LINE_A]: "NA-4471" }),
      [`GET ${QUOTES}`]: { data: { items: [] } },
      ...extra,
    };
  }

  it("lists the recipients as vertical tabs tied to their message, the usual supplier first, each status in words (29, 33)", async () => {
    const asked = { lines: [{ line_id: LINE_A, unit_price_ht_cents: null, price_per: 1 as const }] };
    const user = await openEditor(routes({
      [`GET ${QUOTES}`]: {
        data: {
          items: [
            quote({ id: QUOTE_B, supplier_id: BETA, supplier_name: "Comptoir Bêta", with_references: false, ...asked }),
            quote({ id: QUOTE_G, supplier_id: GAMMA, supplier_name: "Dépôt Gamma", with_references: false, status: "received", received_at: "2026-11-13T10:00:00.000Z", ...asked }),
          ],
        },
      },
    }));
    await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });
    await addCompetitor(user, "Comptoir Bêta");
    await addCompetitor(user, "Dépôt Gamma");

    const list = recipients();
    expect(list).toHaveAttribute("aria-orientation", "vertical");
    const tabs = within(list).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      expect.stringMatching(/^Négoce Alpha.*habituel.*À envoyer/),
      expect.stringMatching(/^Comptoir Bêta.*concurrence.*Envoyée le 12\/11/),
      expect.stringMatching(/^Dépôt Gamma.*concurrence.*Devis reçu le 13\/11/),
    ]);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["false", "false", "true"]);
    // Each card controls the panel of its message, which it names.
    const panel = document.getElementById(tabs[2].getAttribute("aria-controls") ?? "");
    expect(panel).toHaveAttribute("role", "tabpanel");
    expect(panel).toHaveAttribute("aria-labelledby", tabs[2].id);
    expect(within(panel as HTMLElement).getByRole("textbox", { name: "Message pour Dépôt Gamma" })).toHaveValue(COMPETITION);
    // Its card says its quote came: the consultation is not offered again beside the message.
    expect(within(panel as HTMLElement).queryByRole("button", { name: "Consultation envoyée à Dépôt Gamma" })).not.toBeInTheDocument();
  });

  it("shows the selected recipient's message and keeps each retouch to its own recipient across switches (30, 31)", async () => {
    const user = await openEditor(routes({
      [`POST ${QUOTES}`]: (body) => ({ status: 201, data: { item: quote({ message: (body as { message: string }).message, lines: [{ line_id: LINE_A, unit_price_ht_cents: null, price_per: 1 }] }) } }),
    }));
    const alpha = await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });
    expect(recipient("Négoce Alpha")).toHaveAttribute("aria-selected", "true");
    await user.type(alpha, " Merci d’avance.");

    await addCompetitor(user, "Comptoir Bêta");
    // The supplier added is the one selected, its card has the focus; the other message is out of view.
    const betaTab = recipient("Comptoir Bêta");
    expect(betaTab).toHaveAttribute("aria-selected", "true");
    expect(betaTab).toHaveFocus();
    expect(screen.queryByRole("textbox", { name: "Message pour Négoce Alpha" })).not.toBeInTheDocument();
    const beta = screen.getByRole("textbox", { name: "Message pour Comptoir Bêta" });
    expect(beta).toHaveValue(COMPETITION);
    await user.type(beta, " Délai ?");

    await user.click(recipient("Négoce Alpha"));
    expect(screen.getByRole("textbox", { name: "Message pour Négoce Alpha" })).toHaveValue(`${USUAL} Merci d’avance.`);
    expect(screen.getByRole("button", { name: "Rétablir le texte généré" })).toBeVisible();
    await user.click(recipient("Comptoir Bêta"));
    expect(screen.getByRole("textbox", { name: "Message pour Comptoir Bêta" })).toHaveValue(`${COMPETITION} Délai ?`);
    await user.click(recipient("Négoce Alpha"));

    await user.click(screen.getByRole("button", { name: "Consultation envoyée à Négoce Alpha" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({ supplier_id: ALPHA, line_ids: [LINE_A], with_references: true, message: `${USUAL} Merci d’avance.` });
  });

  it("walks the recipients with the arrow keys, Home and End, one tab stop for the list (33)", async () => {
    const user = await openEditor(routes());
    await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });
    await addCompetitor(user, "Comptoir Bêta");
    await addCompetitor(user, "Dépôt Gamma");
    const [alpha, beta, gamma] = within(recipients()).getAllByRole("tab");
    expect(gamma).toHaveFocus();
    expect([alpha, beta, gamma].map((tab) => tab.tabIndex)).toEqual([-1, -1, 0]);

    await user.keyboard("{ArrowDown}");
    expect(alpha).toHaveFocus();
    expect(alpha).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("textbox", { name: "Message pour Négoce Alpha" })).toBeVisible();
    await user.keyboard("{ArrowDown}");
    expect(beta).toHaveFocus();
    expect(beta).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{End}");
    expect(gamma).toHaveFocus();
    await user.keyboard("{Home}");
    expect(alpha).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(gamma).toHaveFocus();
    expect(gamma).toHaveAttribute("aria-selected", "true");
    expect([alpha, beta, gamma].map((tab) => tab.tabIndex)).toEqual([-1, -1, 0]);
  });

  it("withdraws a competitor from its message, selects the usual supplier and gives the focus back to the search (31)", async () => {
    const user = await openEditor(routes());
    await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });
    await addCompetitor(user, "Comptoir Bêta");

    await user.click(screen.getByRole("button", { name: "Retirer Comptoir Bêta de la mise en concurrence" }));

    expect(within(recipients()).getAllByRole("tab").map((tab) => tab.textContent)).toEqual([expect.stringMatching(/^Négoce Alpha/)]);
    expect(recipient("Négoce Alpha")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Mettre en concurrence les lignes de Négoce Alpha" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Message pour Négoce Alpha" })).toHaveValue(USUAL);
  });

  it("creates a supplier the list does not hold by its name, puts it in competition and selects it (32)", async () => {
    const user = await openEditor(routes({
      "POST /api/suppliers": { status: 201, data: { item: { id: DELTA, name: "Quincaillerie Delta" } } },
    }), { canEditCatalogue: true });
    await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });
    await openSearch(user);
    const search = screen.getByRole("combobox", { name: "Ajouter un fournisseur" });
    // The usual supplier is a name the list holds: it is not created again.
    await user.type(search, "negoce ALPHA");
    expect(await screen.findByRole("option", { name: /^Négoce Alpha/ })).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("option", { name: /^Créer le fournisseur/ })).not.toBeInTheDocument();
    await user.clear(search);

    await user.type(search, "  Quincaillerie Delta ");
    await user.click(await screen.findByRole("option", { name: "Créer le fournisseur « Quincaillerie Delta »" }));

    const delta = await screen.findByRole("tab", { name: /^Quincaillerie Delta/ });
    expect(delta).toHaveAttribute("aria-selected", "true");
    expect(delta).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Message pour Quincaillerie Delta" })).toHaveValue(COMPETITION);
    expect(writes()).toEqual([
      { method: "POST", path: "/api/suppliers", body: { action: "create", item: { name: "Quincaillerie Delta" } } },
    ]);
  });

  it("says a refused creation, keeps the typed name and adds no recipient (32)", async () => {
    const user = await openEditor(routes({
      "POST /api/suppliers": { status: 403, error: { code: "FORBIDDEN", message: "Vous ne pouvez pas ajouter de fournisseur." } },
    }), { canEditCatalogue: true });
    await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });
    await openSearch(user);
    await user.type(screen.getByRole("combobox", { name: "Ajouter un fournisseur" }), "Quincaillerie Delta");
    await user.click(await screen.findByRole("option", { name: "Créer le fournisseur « Quincaillerie Delta »" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Vous ne pouvez pas ajouter de fournisseur.");
    const search = screen.getByRole("combobox", { name: "Ajouter un fournisseur" });
    expect(search).toHaveValue("Quincaillerie Delta");
    expect(search).toHaveAttribute("aria-invalid", "true");
    expect(within(recipients()).getAllByRole("tab")).toHaveLength(1);
    expect(writes().map((call) => call.path)).toEqual(["/api/suppliers"]);
  });

  it("says on each card that the consultations could not be read, not that they are still being read (29)", async () => {
    await openEditor(routes({
      [`GET ${QUOTES}`]: { status: 500, error: { code: "INTERNAL", message: "Erreur interne." } },
    }));
    await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });

    await waitFor(() =>
      expect(within(recipients()).getAllByRole("tab")[0]).toHaveTextContent(/Consultations non lues/),
    );
    expect(within(recipients()).getAllByRole("tab")[0]).not.toHaveTextContent(/Lecture en cours/);
  });

  it("holds the search while a supplier is being created, so nothing else is added meanwhile (32)", async () => {
    let release: (reply: Reply) => void = () => {};
    const user = await openEditor(routes({
      "POST /api/suppliers": () => new Promise<Reply>((resolve) => { release = resolve; }),
    }), { canEditCatalogue: true });
    await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });
    await openSearch(user);
    const search = screen.getByRole("combobox", { name: "Ajouter un fournisseur" });
    await user.type(search, "Quincaillerie Delta");
    await user.click(await screen.findByRole("option", { name: "Créer le fournisseur « Quincaillerie Delta »" }));

    await waitFor(() => expect(screen.getByRole("combobox", { name: "Ajouter un fournisseur" })).toBeDisabled());
    release({ status: 201, data: { item: { id: "f4f4f4f4-f4f4-4f4f-8f4f-f4f4f4f4f4f4", name: "Quincaillerie Delta" } } });
    expect(await screen.findByRole("tab", { name: /^Quincaillerie Delta/ })).toHaveAttribute("aria-selected", "true");
    expect(within(recipients()).getAllByRole("tab")).toHaveLength(2);
  });

  it("offers no creation to a member who may not add to the catalogue (32)", async () => {
    const user = await openEditor(routes());
    await screen.findByRole("textbox", { name: "Message pour Négoce Alpha" });
    await openSearch(user);
    await user.type(screen.getByRole("combobox", { name: "Ajouter un fournisseur" }), "Quincaillerie Delta");
    expect(await screen.findByText("Aucun fournisseur trouvé.")).toBeVisible();
    expect(screen.queryByRole("option", { name: /^Créer le fournisseur/ })).not.toBeInTheDocument();
  });
});
