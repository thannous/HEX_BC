import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiAccessCard } from "@/components/ai/AiAccessCard";
import { ClaudeKeyEntry } from "@/components/ai/ClaudeKeyEntry";
import { apiKeyErrorMessage, type ApiKeyErrorCode } from "@/lib/ai/access/api-key-errors";
import type { ClaudeKeyView } from "@/lib/ai/access/claude-key-offer";
import type { ApiKeyAccessState } from "@/lib/ai/access/contracts";

// « Mon profil › Clé API Claude » against a fake of its route. Failure modes: a company that does not read with Claude sees
// something, or its browser asks and prints a 404; the typed key stays in the page; a refused candidate hides the key in
// service; a closed company can still type a key, or cannot remove the one left; a member with both keys cannot tell which
// one a title or a limit is about; a keyboard loses its place with the button it used.

vi.mock("@/app/dashboard/_actions/assistant", () => ({ loadAssistantAiOptions: vi.fn() }));
vi.mock("@/app/dashboard/_actions/chatgpt", () => ({ chooseChatGptPreferences: vi.fn() }));
vi.mock("@/components/ai/ChatGptConnectionCard", () => ({ ChatGptConnectionCard: () => null }));
const page = vi.hoisted(() => ({ url: "" }));
vi.mock("@/components/ai/page-address", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ai/page-address")>();
  return { ...actual, currentPageUrl: () => new URL(page.url) };
});

// Built at run time: no key-shaped literal in the repository (check:repository-hygiene).
const fictionalKey = (suffix: string) => `sk-ant-${"0".repeat(40)}${suffix}`;
const saved = (suffix: string): ClaudeKeyView => ({ status: "saved", connection: { connectionId: "8c3e2b1a-4d5f-4a6b-9c7d-0e1f2a3b4c01", version: 1, suffix,
  placeLabel: "Sur ce Mac", savedAt: "2026-12-24T13:00:00.000Z", lastUsedAt: null } });
const empty: ClaudeKeyView = { status: "empty", placeLabel: "Sur ce Mac" };
const HELP = "Sert à la lecture des plans par Claude, facturée sur votre compte Claude. Créez une clé dans la console Claude, limitée à un espace de travail avec un plafond de dépense. La vérification est gratuite.";

const NO_STORAGE = { status: "unavailable" as const, message: apiKeyErrorMessage("AI_KEY_KEYCHAIN_UNAVAILABLE") };

let openAi: ApiKeyAccessState;
let state: ClaudeKeyView | null;
let refusal: ApiKeyErrorCode | null;
let requests: { method: string; url: string; body: unknown }[];
const refuse = (status: number, code: ApiKeyErrorCode) =>
  Response.json({ ok: false, error: { code, message: apiKeyErrorMessage(code, { provider: "claude" }) } }, { status });

beforeEach(() => {
  page.url = "http://127.0.0.1:3000/dashboard/profile";
  openAi = { status: "empty", placeLabel: "Sur ce Mac" };
  state = empty;
  refusal = null;
  requests = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as { key: string } : null;
    requests.push({ method, url, body });
    if (url === "/api/ai-access/api-key") return Response.json({ ok: true, data: openAi });
    if (url !== "/api/ai-access/claude-key") throw new Error(`Unexpected request ${method} ${url}`);
    if (refusal) return refuse(409, refusal);
    if (!state) return refuse(404, "AI_KEY_CLAUDE_OFF");
    if (method === "PUT") state = saved(body!.key.slice(-4));
    if (method === "DELETE") state = state.closed ? { ...empty, closed: true } : empty;
    return Response.json({ ok: true, data: state });
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole("button", { name });
/** As a keyboard does: the button has the focus, then acts. */
const press = (name: string) => { button(name).focus(); fireEvent.click(button(name)); };
const titles = () => screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
/** The title names the section and its field. */
const field = () => screen.queryByLabelText<HTMLInputElement>("Clé API Claude", { selector: "input" });
const findField = () => screen.findByLabelText<HTMLInputElement>("Clé API Claude", { selector: "input" });
const type = async (value: string) => fireEvent.change(await findField(), { target: { value } });

describe("in « Accès IA »", () => {
  it("is neither drawn nor asked about unless the page offers it", async () => {
    render(<AiAccessCard />);
    expect(await screen.findByLabelText("Clé API OpenAI")).toBeVisible();
    expect(document.body).not.toHaveTextContent(/Claude/);
    expect(titles()).toEqual(expect.arrayContaining(["Plafonds de ma clé API", "Clé API"]));
    expect(requests.map(({ url }) => url)).toEqual(["/api/ai-access/api-key"]);
  });

  it("comes after the OpenAI key, which then says its provider, as its limits do", async () => {
    render(<AiAccessCard claudeKey />);
    await findField();
    expect(titles()).toEqual(expect.arrayContaining(["Plafonds de ma clé API OpenAI"]));
    expect(titles().slice(-2)).toEqual(["Clé API OpenAI", "Clé API Claude"]);
    // Other screens link to it.
    expect(screen.getByRole("heading", { name: "Clé API OpenAI" })).toHaveAttribute("id", "section-cle-api");
    expect(screen.getAllByText("Clé API OpenAI")).toHaveLength(1);
    expect(screen.getByLabelText("Clé API OpenAI", { selector: "input" })).toBeVisible();
  });

  it("does not repeat that the storage is unavailable, said for the OpenAI key", async () => {
    openAi = NO_STORAGE;
    state = NO_STORAGE;
    render(<AiAccessCard claudeKey />);
    await waitFor(() => expect(requests).toHaveLength(2));
    await waitFor(() => expect(screen.getAllByText(NO_STORAGE.message)).toHaveLength(1));
    expect(screen.queryByRole("heading", { name: "Clé API Claude" })).toBeNull();
  });
});

describe("ClaudeKeyEntry", () => {
  it("draws nothing while it loads, nor when the company was closed since the page was served", async () => {
    state = null;
    const { container } = render(<ClaudeKeyEntry />);
    expect(container).toBeEmptyDOMElement();
    await waitFor(() => expect(requests).toHaveLength(1));
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
  });

  it("sends the key once, empties the field, then shows its last four characters only", async () => {
    const key = fictionalKey("7K2F");
    render(<ClaudeKeyEntry />);
    expect(await findField()).toHaveAttribute("type", "password");
    expect(field()).toHaveAccessibleDescription(HELP);
    expect(screen.getByRole("link", { name: "Ouvrir la console Claude" })).toHaveAttribute("href", "https://platform.claude.com/keys/api-keys");
    expect(button("Vérifier et enregistrer")).toBeDisabled();
    await type(key);
    fireEvent.click(button("Vérifier et enregistrer"));
    expect(await screen.findByText("Clé •••• 7K2F vérifiée et enregistrée sur cette machine.")).toBeVisible();
    expect(field()).toBeNull();
    expect(requests).toEqual([{ method: "GET", url: "/api/ai-access/claude-key", body: null }, { method: "PUT", url: "/api/ai-access/claude-key", body: { key } }]);
    fireEvent.click(button("Remplacer"));
    expect(screen.getByLabelText("Nouvelle clé")).toHaveValue("");
    expect(document.body.innerHTML).not.toContain(key);
  });

  it("keeps the key in service on screen when a replacement is refused, with the reason", async () => {
    state = saved("7K2F");
    render(<ClaudeKeyEntry />);
    fireEvent.click(await screen.findByRole("button", { name: "Remplacer" }));
    const input = screen.getByLabelText("Nouvelle clé");
    expect(input).toHaveAccessibleDescription("La clé actuelle reste en service tant que la nouvelle n’est pas vérifiée.");
    const shown = vi.spyOn(Element.prototype, "scrollIntoView");
    refusal = "AI_KEY_WORKSPACE";
    fireEvent.change(input, { target: { value: fictionalKey("9XYZ") } });
    fireEvent.click(button("Vérifier et enregistrer"));
    const alert = await screen.findByText("Cette clé vaut pour toute l’organisation. Créez une clé limitée à un espace de travail.");
    // Under the field, before its help and the buttons.
    expect(input.compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(alert.compareDocumentPosition(screen.getByText(/^La clé actuelle reste/))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(shown.mock.contexts).toEqual([screen.getByRole("alert")]);
    expect(input).toHaveAccessibleDescription(/^Cette clé vaut pour toute l’organisation\./);
    expect(screen.getByText(/^Clé •••• 7K2F vérifiée/)).toBeVisible();
    fireEvent.click(button("Annuler"));
    expect(screen.queryByLabelText("Nouvelle clé")).toBeNull();
    expect(screen.queryByText(/toute l’organisation/)).toBeNull();
  });

  it("does not send the member of a refused key where they already are", async () => {
    render(<ClaudeKeyEntry />);
    await type(fictionalKey("7K2F"));
    refusal = "AI_KEY_REFUSED";
    fireEvent.click(button("Vérifier et enregistrer"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Claude a refusé cette clé. Vérifiez qu’elle est copiée en entier et toujours active.");
  });

  it("keeps the place of a keyboard after every action, and saves with Enter", async () => {
    state = saved("7K2F");
    render(<ClaudeKeyEntry />);
    await screen.findByRole("button", { name: "Remplacer" });
    expect(document.body).toHaveFocus();
    press("Remplacer");
    const input = screen.getByLabelText("Nouvelle clé");
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(requests).toHaveLength(1);
    press("Annuler");
    expect(button("Remplacer")).toHaveFocus();

    press("Remplacer");
    refusal = "AI_KEY_WORKSPACE";
    fireEvent.change(screen.getByLabelText("Nouvelle clé"), { target: { value: fictionalKey("9XYZ") } });
    press("Vérifier et enregistrer");
    await screen.findByRole("alert");
    expect(screen.getByLabelText("Nouvelle clé")).toHaveFocus();
    refusal = null;
    fireEvent.keyDown(screen.getByLabelText("Nouvelle clé"), { key: "Enter" });
    expect(await screen.findByText(/^Clé •••• 9XYZ vérifiée/)).toHaveFocus();

    press("Retirer");
    expect(button("Annuler")).toHaveFocus();
    press("Annuler");
    expect(button("Retirer")).toHaveFocus();
    press("Retirer");
    refusal = "AI_KEY_BUSY";
    press("Retirer la clé");
    await screen.findByRole("alert");
    expect(button("Retirer la clé")).toHaveFocus();
    refusal = null;
    press("Retirer la clé");
    expect((await screen.findByText(/^Clé retirée de MergeOne\./)).closest("[role=status]")).toHaveFocus();
  });

  it("leaves the focus where the member went during the check", async () => {
    render(<><ClaudeKeyEntry /><button>Ailleurs</button></>);
    await type(fictionalKey("7K2F"));
    press("Vérifier et enregistrer");
    button("Ailleurs").focus();
    await screen.findByText(/^Clé •••• 7K2F vérifiée/);
    expect(button("Ailleurs")).toHaveFocus();
  });

  it("asks before it removes the key, then says to revoke it at Claude", async () => {
    state = saved("7K2F");
    render(<ClaudeKeyEntry />);
    fireEvent.click(await screen.findByRole("button", { name: "Retirer" }));
    expect(requests).toHaveLength(1);
    fireEvent.click(button("Retirer la clé"));
    expect(await screen.findByText(/^Clé retirée de MergeOne\./)).toBeVisible();
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Révoquer la clé chez Claude"]);
    expect(field()).toHaveValue("");
  });

  it("offers the removal alone once the company is closed, then no field", async () => {
    state = { ...saved("7K2F"), closed: true };
    render(<ClaudeKeyEntry />);
    expect(await screen.findByText("Cette clé ne sert plus : la lecture par Claude est fermée pour votre entreprise.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Remplacer" })).toBeNull();
    fireEvent.click(button("Retirer"));
    fireEvent.click(button("Retirer la clé"));
    expect(await screen.findByText(/^Clé retirée de MergeOne\./)).toBeVisible();
    expect(field()).toBeNull();
    expect(screen.queryByText(/ne sert plus/)).toBeNull();
  });

  it("offers no field where the key would travel in clear; a saved one can still be removed", async () => {
    page.url = "http://atelier-mac.local:3000/dashboard/profile";
    const { container } = render(<ClaudeKeyEntry />);
    await waitFor(() => expect(requests).toHaveLength(1));
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
    cleanup();
    state = saved("7K2F");
    render(<ClaudeKeyEntry />);
    expect(await screen.findByRole("button", { name: "Retirer" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Remplacer" })).toBeNull();
  });

  it("says why its state cannot be read, or its storage used", async () => {
    refusal = "AI_KEY_UNEXPECTED";
    render(<ClaudeKeyEntry />);
    expect(await screen.findByRole("alert")).toHaveTextContent(apiKeyErrorMessage("AI_KEY_UNEXPECTED"));
    cleanup();
    refusal = null;
    state = { status: "unavailable", message: apiKeyErrorMessage("AI_KEY_PROFILE_PROTECTION") };
    render(<ClaudeKeyEntry />);
    expect(await screen.findByText(/utilise une autre protection/)).toBeVisible();
    expect(field()).toBeNull();
  });
});
