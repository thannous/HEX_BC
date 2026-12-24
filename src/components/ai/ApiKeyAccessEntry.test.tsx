import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiKeyErrorMessage } from "@/lib/ai/access/api-key-errors";
import type { ApiKeyAccessState, ApiKeyOfferedModel } from "@/lib/ai/access/contracts";

// « Mon profil › Clé API » against a fake of its local routes. Failure modes,
// written before the screen: the saved key comes back to the page (prop,
// field, text) or can be revealed or copied; a key that may not list models is
// called invalid; a failed replacement hides the key in service; a removal
// does not say the key must also be revoked at OpenAI; a hosted build offers a
// field it cannot keep safely.

// Built at run time: no key-shaped literal in the repository (check:repository-hygiene).
const fictionalKey = (filler: string, suffix: string) => `sk-proj-${filler.repeat(40)}${suffix}`;
const KEY = fictionalKey("0", "7K2F");
const MODELS: ApiKeyOfferedModel[] = [
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", reasoningEfforts: ["none", "low", "medium", "high", "xhigh", "max"], defaultReasoningEffort: "medium", verified: true },
];
const saved = (suffix: string, version = 1, placeLabel = "Sur ce Mac"): ApiKeyAccessState => ({ status: "saved", connection: { provider: "openai", place: "local", placeLabel,
  suffix, verification: "models_listed", connectionId: `8c3e2b1a-4d5f-4a6b-9c7d-0e1f2a3b4c${String(version).padStart(2, "0")}`, version, savedAt: "2026-11-18T13:00:00.000Z", lastTest: null, lastUsedAt: null, offeredModels: MODELS } });

type Route = { method: string; path: string; body: Record<string, unknown> | null };
let state: ApiKeyAccessState;
let requests: Route[];
let refuse: Set<string>;
let listingForbidden: boolean;

function reply(data: unknown, status = 200) {
  return new Response(JSON.stringify(status === 200 ? { ok: true, data } : { ok: false, error: data }), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  state = { status: "empty", placeLabel: "Sur ce Mac" };
  requests = [];
  refuse = new Set();
  listingForbidden = false;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const route = { method: init?.method ?? "GET", path: input, body: typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null };
    requests.push(route);
    // As the routes: a body is JSON and says so.
    if (route.body && new Headers(init?.headers).get("content-type") !== "application/json") return reply({ code: "AI_KEY_BODY", message: "Corps JSON requis." }, 400);
    if (route.path === "/api/ai-access/api-key" && route.method === "GET") return reply(state);
    if (route.path === "/api/ai-access/api-key" && route.method === "PUT") {
      const key = String(route.body?.key);
      if (refuse.has(key)) return reply({ code: "AI_KEY_REFUSED", message: "OpenAI a refusé cette clé. Remplacez-la dans Mon profil pour poursuivre." }, 409);
      if (listingForbidden && !route.body?.testModel) return reply({ outcome: "needs_model_test", models: MODELS.map((model) => ({ ...model, verified: false })) });
      if (state.status === "unavailable") throw new Error("Cannot save without secure storage");
      state = saved(key.slice(-4), state.status === "saved" ? state.connection.version + 1 : 1,
        state.status === "saved" ? state.connection.placeLabel : state.placeLabel);
      return reply({ outcome: "saved", state, models: MODELS, testCostNanoUsd: route.body?.testModel ? 3_000_000 : null });
    }
    if (route.path === "/api/ai-access/api-key" && route.method === "DELETE") {
      state = { status: "empty", placeLabel: "Sur ce Mac" };
      return reply(state);
    }
    throw new Error(`Unexpected request ${route.method} ${route.path}`);
  }));
});

const page = vi.hoisted(() => ({ url: "http://127.0.0.1:3000/dashboard/profile" }));
vi.mock("@/components/ai/page-address", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ai/page-address")>();
  return { ...actual, currentPageUrl: () => new URL(page.url) };
});
beforeEach(() => {
  page.url = "http://127.0.0.1:3000/dashboard/profile";
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const { ApiKeyAccessEntry } = await import("@/components/ai/ApiKeyAccessEntry");

async function typeKey(value: string) {
  const field = await screen.findByLabelText("Clé API OpenAI");
  expect(field.getAttribute("type")).toBe("password");
  fireEvent.change(field, { target: { value } });
}

describe("ApiKeyAccessEntry", () => {
  it("sends the key once, empties the field and then shows only its masked description", async () => {
    render(<ApiKeyAccessEntry />);
    expect(await screen.findByText(/seront facturées sur votre compte API OpenAI/)).toBeTruthy();
    await typeKey(KEY);
    fireEvent.click(screen.getByRole("button", { name: "Vérifier et enregistrer" }));
    expect(await screen.findByText("OpenAI · •••• 7K2F · Sur ce Mac")).toBeTruthy();
    expect(screen.getByText("Clé reconnue")).toBeTruthy();
    expect(screen.getByText(/Clé vérifiée par OpenAI et enregistrée dans votre profil local/)).toBeVisible();
    expect(screen.queryByLabelText("Clé API OpenAI")).toBeNull();
    expect(requests.filter((request) => JSON.stringify(request.body ?? "").includes(KEY))).toHaveLength(1);
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(screen.queryByRole("button", { name: /afficher|révéler|copier/i })).toBeNull();
    for (const name of ["Tester le modèle", "Remplacer", "Retirer"]) expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(await screen.findByText(/petit appel facturable sur votre compte API OpenAI, au plus 0,02 \$ US, sans aucun document client/)).toBeTruthy();
  });

  it("uses the same single masked field on a local server with encrypted profiles", async () => {
    state = { status: "empty", placeLabel: "Sur ce serveur" };
    render(<ApiKeyAccessEntry />);
    const field = await screen.findByLabelText("Clé API OpenAI");
    expect(field).toHaveAccessibleDescription(/voix.*clé.*ici/);
    expect(document.querySelectorAll("input")).toHaveLength(1);
    const help = screen.getByRole("button", { name: "À propos de la clé API" });
    fireEvent.click(help);
    expect(await screen.findByText(/Sur ce serveur, MergeOne chiffre la clé.*profil/)).toBeVisible();
    expect(document.body).not.toHaveTextContent(/Mac|Trousseau|variable d’environnement/);
    expect(requests.map(({ method }) => method)).toEqual(["GET"]);
    fireEvent.click(help);
    await typeKey(KEY);
    fireEvent.click(screen.getByRole("button", { name: "Vérifier et enregistrer" }));
    expect(await screen.findByText("OpenAI · •••• 7K2F · Sur ce serveur")).toBeVisible();
    expect(screen.getByText(/Clé vérifiée par OpenAI et enregistrée dans votre profil local/)).toBeVisible();
    expect(document.body).not.toHaveTextContent(/Mac|Trousseau/);
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(requests.map(({ method }) => method)).toEqual(["GET", "PUT"]);
  });

  it("offers an empty field for a previous installation and uses only the key entered here", async () => {
    const notice = apiKeyErrorMessage("AI_KEY_PROFILE_REQUIRED");
    state = { status: "empty", placeLabel: "Sur ce Mac", noticeCode: "AI_KEY_PROFILE_REQUIRED", notice };
    render(<ApiKeyAccessEntry />);
    const field = await screen.findByLabelText("Clé API OpenAI");
    expect(field).toHaveValue("");
    expect(screen.getByText(notice)).toBeVisible();
    expect(screen.getByText("À configurer")).toBeVisible();
    expect(field).toHaveAccessibleDescription(/voix.*clé.*ici/);
    expect(screen.queryByRole("button", { name: /Tester|Actualiser|Remplacer|Retirer/ })).toBeNull();
    expect(requests.map(({ method }) => method)).toEqual(["GET"]);
    await typeKey(KEY);
    fireEvent.click(screen.getByRole("button", { name: "Vérifier et enregistrer" }));
    expect(await screen.findByText("OpenAI · •••• 7K2F · Sur ce Mac")).toBeVisible();
    expect(requests.map(({ method }) => method)).toEqual(["GET", "PUT"]);
    expect(requests[1].body).toMatchObject({ provider: "openai", key: KEY });
    expect(screen.queryByText(notice)).toBeNull();
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it("explains what encrypts the saved profile key without offering a second source of API keys", async () => {
    render(<ApiKeyAccessEntry />);
    fireEvent.click(await screen.findByRole("button", { name: "À propos de la clé API" }));
    expect(await screen.findByText(/Le Trousseau.*clé de chiffrement/)).toBeVisible();
    expect(screen.getByText(/ancienne clé API du Trousseau/)).toBeVisible();
    expect(requests).toHaveLength(1);
  });

  it("offers an explicit model test to a key that may not list models, instead of calling it invalid", async () => {
    listingForbidden = true;
    render(<ApiKeyAccessEntry />);
    await typeKey(KEY);
    fireEvent.click(screen.getByRole("button", { name: "Vérifier et enregistrer" }));
    // Review round 2, item J: never stated as a fact that the key lacks the permission (a 401 may mean it is invalid).
    expect(await screen.findByText("Cette clé ne donne pas la liste des modèles : elle est peut-être restreinte ou invalide.")).toBeTruthy();
    expect(screen.queryByText(/refusé/)).toBeNull();
    expect(screen.getByLabelText("Modèle à tester")).toHaveFocus();
    // Enter never starts a test, which is billed.
    fireEvent.keyDown(screen.getByLabelText("Clé API OpenAI"), { key: "Enter" });
    expect(requests.filter(({ method }) => method === "PUT")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Tester le modèle et enregistrer" }));
    expect(await screen.findByText(/Clé enregistrée : le modèle a répondu. Coût estimé du test : moins de 0,01 \$ US./)).toBeTruthy();
    expect(requests.filter((request) => request.method === "PUT").at(-1)?.body).toMatchObject({ testModel: "gpt-6.1-terra" });
    expect(requests.some((request) => request.path.endsWith("/models"))).toBe(false);
  });

  it("keeps the key in service on screen when a replacement is refused", async () => {
    state = saved("7K2F");
    const candidate = fictionalKey("1", "9XYZ");
    refuse.add(candidate);
    render(<ApiKeyAccessEntry />);
    fireEvent.click(await screen.findByRole("button", { name: "Remplacer" }));
    expect(screen.getByText(/La clé actuelle reste en service tant que la nouvelle n’est pas vérifiée./)).toBeTruthy();
    await typeKey(candidate);
    fireEvent.click(screen.getByRole("button", { name: "Vérifier et enregistrer" }));
    expect(await screen.findByText("OpenAI a refusé cette clé. Remplacez-la dans Mon profil pour poursuivre.")).toBeTruthy();
    expect(screen.getByText("OpenAI · •••• 7K2F · Sur ce Mac")).toBeTruthy();
  });

  it("recognizes a Claude key typed here, which also begins with « sk- »", async () => {
    render(<ApiKeyAccessEntry />);
    await typeKey(`sk-ant-${"0".repeat(40)}`);
    const code = "AI_KEY_FORMAT";
    vi.mocked(fetch).mockImplementation(async () => reply({ code, message: apiKeyErrorMessage(code) }, 400));
    fireEvent.click(screen.getByRole("button", { name: "Vérifier et enregistrer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^C’est une clé Claude, pas une clé OpenAI\.$/);
    await typeKey("sk-court");
    fireEvent.click(screen.getByRole("button", { name: "Vérifier et enregistrer" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(apiKeyErrorMessage(code)));
  });

  it("removes the key and says to revoke it at OpenAI", async () => {
    state = saved("7K2F");
    render(<ApiKeyAccessEntry />);
    fireEvent.click(await screen.findByRole("button", { name: "Retirer" }));
    fireEvent.click(screen.getByRole("button", { name: "Retirer la clé" }));
    expect(await screen.findByText(/Clé retirée de MergeOne. Un appel déjà envoyé peut encore être facturé/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Révoquer la clé chez OpenAI" }).getAttribute("href")).toBe("https://platform.openai.com/api-keys");
    await waitFor(() => expect(screen.getByLabelText("Clé API OpenAI")).toBeTruthy());
  });

  it("stops showing a positive status for a key the local profile cannot verify", async () => {
    state = saved("7K2F");
    render(<ApiKeyAccessEntry />);
    const button = await screen.findByRole("button", { name: "Actualiser les modèles" });
    const code = "AI_KEY_PROFILE_MISMATCH";
    vi.mocked(fetch).mockResolvedValueOnce(reply({ code, message: apiKeyErrorMessage(code) }, 409));
    fireEvent.click(button);
    expect(await screen.findByText("À remplacer")).toBeVisible();
    expect(screen.queryByText("Clé reconnue")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remplacer" }));
    expect(screen.queryByText(/reste en service/)).toBeNull();
    await typeKey(fictionalKey("2", "NEW2"));
    fireEvent.click(screen.getByRole("button", { name: "Vérifier et enregistrer" }));
    expect(await screen.findByText("OpenAI · •••• NEW2 · Sur ce Mac")).toBeVisible();
    expect(screen.getByText("Clé reconnue")).toBeVisible();
  });

  it("draws the saved key and its models without asking for the model list", async () => {
    state = saved("7K2F");
    render(<ApiKeyAccessEntry />);
    expect(await screen.findByRole("option", { name: "GPT-6.1 Terra" })).toBeTruthy();
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual(["GET /api/ai-access/api-key"]);
  });

  describe("with an HTTPS proxy origin declared", () => {
    beforeEach(() => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS", "https://poste.exemple.ts.net");
    });

    it("saves a key typed on that origin, where it travels under TLS", async () => {
      page.url = "https://poste.exemple.ts.net/dashboard/profile";
      render(<ApiKeyAccessEntry />);
      await typeKey(KEY);
      fireEvent.click(screen.getByRole("button", { name: "Vérifier et enregistrer" }));
      expect(await screen.findByText("OpenAI · •••• 7K2F · Sur ce Mac")).toBeTruthy();
      expect(requests.filter((request) => request.method === "PUT" && request.body?.key === KEY)).toHaveLength(1);
      expect(screen.queryByText(apiKeyErrorMessage("AI_KEY_LOOPBACK_ONLY"))).toBeNull();
    });

    it("replaces a saved key from that origin", async () => {
      state = saved("7K2F");
      page.url = "https://poste.exemple.ts.net/dashboard/profile";
      render(<ApiKeyAccessEntry />);
      fireEvent.click(await screen.findByRole("button", { name: "Remplacer" }));
      await typeKey(fictionalKey("1", "9XYZ"));
      fireEvent.click(screen.getByRole("button", { name: "Vérifier et enregistrer" }));
      expect(await screen.findByText("OpenAI · •••• 9XYZ · Sur ce Mac")).toBeTruthy();
    });

    it.each([
      ["a host reached over plain HTTP", "http://atelier-mac.local:3000/dashboard/profile", "http://127.0.0.1:3000/dashboard/profile"],
      ["the declared name over plain HTTP", "http://poste.exemple.ts.net:3000/dashboard/profile", "http://127.0.0.1:3000/dashboard/profile"],
      ["the declared name on another port", "https://poste.exemple.ts.net:8443/dashboard/profile", null],
      ["an HTTPS name that is not declared", "https://mergeone.dev.test/dashboard/profile", null],
    ])("offers no field on %s: the key would travel in clear", async (_case, url, link) => {
      page.url = url;
      render(<ApiKeyAccessEntry />);
      expect(await screen.findByText(/127\.0\.0\.1.*HTTPS déclarée/)).toBeTruthy();
      expect(screen.queryByLabelText("Clé API OpenAI")).toBeNull();
      // The loopback link only where Next's own port is known: an http page with an explicit port.
      expect(screen.queryByRole("link", { name: /127\.0\.0\.1/ })?.getAttribute("href") ?? null).toBe(link);
    });
  });

  it("offers the field on the loopback address only when no proxy is declared", async () => {
    page.url = "http://atelier-mac.local:3000/dashboard/profile";
    render(<ApiKeyAccessEntry />);
    expect(await screen.findByText(/127\.0\.0\.1.*HTTPS déclarée/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "http://127.0.0.1:3000/dashboard/profile" }).getAttribute("href")).toBe("http://127.0.0.1:3000/dashboard/profile");
    expect(screen.queryByLabelText("Clé API OpenAI")).toBeNull();
    // A saved key stays visible, testable and removable from there: none of these sends the key.
    cleanup();
    state = saved("7K2F");
    render(<ApiKeyAccessEntry />);
    expect(await screen.findByText("OpenAI · •••• 7K2F · Sur ce Mac")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remplacer" })).toBeNull();
    expect(screen.getByRole("button", { name: "Retirer" })).toBeTruthy();
  });

  it("offers no field in a hosted build: the API key belongs to a local profile", async () => {
    vi.stubEnv("NODE_ENV", "production");
    render(<ApiKeyAccessEntry />);
    expect(await screen.findByText(/réservée aux installations locales de MergeOne/)).toBeVisible();
    expect(screen.getByText("En local uniquement")).toBeVisible();
    expect(screen.queryByLabelText("Clé API OpenAI")).toBeNull();
    expect(requests).toEqual([]);
  });

  it("explains missing local encrypted storage without requesting another secret", async () => {
    state = { status: "unavailable", message: apiKeyErrorMessage("AI_KEY_KEYCHAIN_UNAVAILABLE") };
    render(<ApiKeyAccessEntry />);
    expect(await screen.findByText(/stockage chiffré.*administrateur/)).toBeVisible();
    expect(screen.getByText("Indisponible")).toBeVisible();
    expect(document.body).not.toHaveTextContent(/Mac|Trousseau|variable d’environnement/);
    expect(requests.map(({ method }) => method)).toEqual(["GET"]);
    expect(screen.queryByLabelText("Clé API OpenAI")).toBeNull();
  });
});
