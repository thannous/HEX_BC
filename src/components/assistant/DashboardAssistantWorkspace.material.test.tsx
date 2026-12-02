import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useContext, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AssistantMaterialDraft } from "@/lib/assistant/workflow-contract";

import { saveAssistantMaterialFromPage } from "@/app/dashboard/_actions/assistant-workflows";

import DashboardAssistantWorkspace from "./DashboardAssistantWorkspace";
import { useDashboardAssistant } from "./dock-context";
import { AssistantInteractionContext } from "./interaction-context";

const projectId = "6d1f0000-0000-4000-8000-000000000001";
const martin = { id: "6d1f0000-0000-4000-8000-000000000002", name: "L. Martin" };
const route = vi.hoisted(() => ({ path: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => route.path,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/app/dashboard/_actions/assistant", () => ({
  loadAssistantAiOptions: vi.fn(async () => ({ ok: false, message: "Aucune source IA configurée." })),
}));
vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({
  loadAssistantMaterialTechnicians: vi.fn(async () => ({ ok: true, data: { projectName: "Affaire fictive", technicians: [martin] } })),
  saveAssistantMaterialFromPage: vi.fn(),
  readAssistantCctpFromPage: vi.fn(),
  prepareAssistantMaterialFromPage: vi.fn(),
  readEstimateSendBlockersFromPage: vi.fn(),
  readSelectedEstimateLineFromPage: vi.fn(),
}));
// The conversation of the page, reduced to what this test needs: its composer and a dictation that drafts a request.
vi.mock("./AssistantSessionPanel", () => ({
  default: function Conversation({ visible }: { visible: boolean }) {
    const interaction = useContext(AssistantInteractionContext);
    const register = interaction?.materialCardSlot;
    const slot = useCallback((element: HTMLElement | null) => register?.("page", element), [register]);
    const [opened, setOpened] = useState("");
    const [reason, setReason] = useState("");
    // Drawing the card in another conversation: a new element where it ends, so the card is mounted again.
    const [drawing, setDrawing] = useState(0);
    return <div hidden={!visible}>
      <div role="log" aria-label="Conversation">
        <p>Question précédente</p>
        <div key={drawing} ref={slot} />
      </div>
      <textarea aria-label="Votre message à l’assistant" />
      <button type="button" onClick={() => setDrawing((count) => count + 1)}>Changer de conversation</button>
      <button type="button" onClick={() => setOpened(String(interaction?.showWorkflow({
        ...dictated, projectId: window.location.pathname.split("/")[3] ?? projectId,
      })))}>Dicter la demande</button>
      <output role="status" aria-label="Dictée ouverte">{opened}</output>
      <button type="button" onClick={() => setReason(interaction?.materialDraftBlocked?.() ?? "aucune")}>Lire la raison du refus</button>
      <output role="status" aria-label="Raison du refus">{reason}</output>
    </div>;
  },
}));

const dictated: AssistantMaterialDraft = { kind: "material", projectId, draft: {
  lines: [
    { productType: "Coude cuivre", quantity: 12, unit: "u", dimension: "42", check: { quantity: "found", dimension: "found" } },
    { productType: "Vanne à sphère", quantity: 6, unit: "u", dimension: "DN 50", check: { quantity: "not_found", dimension: "found" } },
  ],
  urgent: true, neededOn: null, technicianId: martin.id, technicianName: "L. Martin",
} };

const MATERIALS = `/dashboard/affaires/${projectId}/demandes-materiel`;
/** Opens a page of the application, as the router would. */
function visit(path: string) {
  route.path = path;
  window.history.replaceState(null, "", path);
}
beforeEach(() => visit(MATERIALS));
afterEach(() => sessionStorage.clear());

function Page() {
  const dock = useDashboardAssistant();
  return <div ref={dock?.setHeaderTarget} />;
}

it("keeps the member's corrections when the chatbox folds and reopens, and refuses a second dictation while the draft is open", async () => {
  const user = userEvent.setup();
  // A draft opens only on the page it was asked from.
  window.history.replaceState(null, "", `/dashboard/affaires/${projectId}/demandes-materiel`);
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Page /></DashboardAssistantWorkspace>);
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  await user.click(await screen.findByRole("button", { name: "Dicter la demande" }));
  const chatbox = screen.getByRole("region", { name: "Assistant MergeOne" });
  // The card is drawn in the conversation, after its messages, as the other cards of the chatbox.
  const draft = await within(screen.getByRole("log", { name: "Conversation" })).findByRole("form", { name: "Brouillon de demande de matériel" });
  expect(chatbox).toContainElement(draft);
  await within(draft).findByRole("option", { name: "L. Martin" });

  await user.click(within(draft).getByRole("button", { name: /^Ligne 2 :/ }));
  const quantity = within(within(draft).getByRole("group", { name: "Ligne 2" })).getByRole("textbox", { name: "Quantité" });
  await user.clear(quantity);
  await user.type(quantity, "8");

  await user.click(screen.getByRole("button", { name: "Réduire l’assistant" }));
  expect(chatbox).not.toBeVisible();
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  expect(within(draft).getByRole("button", { name: /^Ligne 2 :/ })).toHaveTextContent("68u");
  expect(within(draft).getByRole("button", { name: "Enregistrer le brouillon" })).toBeEnabled();

  await user.click(screen.getByRole("button", { name: "Dicter la demande" }));
  expect(within(draft).getByRole("status")).toHaveTextContent("Terminez ce brouillon avant de reformuler la nouvelle demande.");
  expect(within(draft).getByRole("button", { name: /^Ligne 2 :/ })).toHaveTextContent("68u");

  await user.click(within(draft).getByRole("button", { name: "Abandonner" }));
  expect(draft).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Votre message à l’assistant" })).toHaveFocus());
});

const DRAFT = { name: "Brouillon de demande de matériel" };
const PENDING = "Votre nouvelle demande n’a pas été ouverte : un enregistrement précédent attend. Retrouvez la demande ou abandonnez l’enregistrement d’abord.";

it("opens an earlier save left unresolved instead of a new dictation, says so, and lets the member abandon it", async () => {
  const user = userEvent.setup();
  window.history.replaceState(null, "", `/dashboard/affaires/${projectId}/demandes-materiel`);
  const attempt = {
    id: crypto.randomUUID(), projectId, technicianId: null, neededOn: null, urgent: false,
    lines: [{ productType: "Manchon cuivre", quantity: 4, unit: "u", dimension: null }],
  };
  const key = `assistant-material-draft:fixture-tenant:fixture-user:${projectId}`;
  sessionStorage.setItem(key, JSON.stringify(attempt));
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Page /></DashboardAssistantWorkspace>);
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  await user.click(await screen.findByRole("button", { name: "Lire la raison du refus" }));
  expect(screen.getByRole("status", { name: "Raison du refus" })).toHaveTextContent("pending");

  await user.click(screen.getByRole("button", { name: "Dicter la demande" }));
  const draft = await screen.findByRole("form", DRAFT);
  expect(within(draft).getByRole("status")).toHaveTextContent(PENDING);
  expect(within(draft).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Manchon cuivre4u"]);
  expect(screen.getByRole("status", { name: "Dictée ouverte" })).toHaveTextContent("false");

  await user.click(within(draft).getByRole("button", { name: "Abandonner l’enregistrement" }));
  expect(draft).not.toBeInTheDocument();
  expect(sessionStorage.getItem(key)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Dicter la demande" }));
  const next = await screen.findByRole("form", DRAFT);
  expect(within(next).queryByRole("status")).not.toBeInTheDocument();
  expect(within(next).getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByRole("status", { name: "Dictée ouverte" })).toHaveTextContent("true");
});

it("leaves room for the next dictation once a request is saved", async () => {
  const user = userEvent.setup();
  window.history.replaceState(null, "", `/dashboard/affaires/${projectId}/demandes-materiel`);
  vi.mocked(saveAssistantMaterialFromPage).mockImplementation(async (_owner, form) => ({ ok: true, data: (form as { id: string }).id }));
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Page /></DashboardAssistantWorkspace>);
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  await user.click(await screen.findByRole("button", { name: "Dicter la demande" }));
  const draft = await screen.findByRole("form", DRAFT);
  await within(draft).findByRole("option", { name: "L. Martin" });
  await user.click(within(draft).getByRole("button", { name: /^Ligne 2 :/ }));
  await user.click(within(draft).getByRole("button", { name: "Marquer la quantité vérifiée" }));
  await user.click(within(draft).getByRole("button", { name: "Enregistrer le brouillon" }));
  expect(await screen.findByRole("link", { name: "Ouvrir la demande" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Lire la raison du refus" }));
  expect(screen.getByRole("status", { name: "Raison du refus" })).toHaveTextContent("aucune");

  await user.click(screen.getByRole("button", { name: "Dicter la demande" }));
  const next = await screen.findByRole("form", DRAFT);
  expect(within(next).queryByRole("status")).not.toBeInTheDocument();
  expect(screen.getByRole("status", { name: "Dictée ouverte" })).toHaveTextContent("true");
});

it("keeps the draft and its corrections across the pages of its affaire, and drops it once the affaire is left", async () => {
  const user = userEvent.setup();
  const workspace = () => <DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Page /></DashboardAssistantWorkspace>;
  const { rerender } = render(workspace());
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  await user.click(await screen.findByRole("button", { name: "Dicter la demande" }));
  const draft = await screen.findByRole("form", DRAFT);
  await within(draft).findByRole("option", { name: "L. Martin" });
  await user.click(within(draft).getByRole("button", { name: /^Ligne 2 :/ }));
  const quantity = within(within(draft).getByRole("group", { name: "Ligne 2" })).getByRole("textbox", { name: "Quantité" });
  await user.clear(quantity);
  await user.type(quantity, "8");

  // Achats → the affaire's page → Achats: both offer the dictation, the draft follows.
  visit(`/dashboard/affaires/${projectId}`);
  rerender(workspace());
  visit(MATERIALS);
  rerender(workspace());
  const kept = await screen.findByRole("form", DRAFT);
  expect(within(kept).getByRole("button", { name: /^Ligne 2 :/ })).toHaveTextContent("68u");
  expect(vi.mocked(saveAssistantMaterialFromPage)).not.toHaveBeenCalled();

  // Leaving the affaire drops it.
  visit("/dashboard/affaires");
  rerender(workspace());
  expect(screen.queryByRole("form", DRAFT)).not.toBeInTheDocument();
  visit(MATERIALS);
  rerender(workspace());
  expect(screen.queryByRole("form", DRAFT)).not.toBeInTheDocument();
});

describe("an earlier save left unresolved, its card gone", () => {
  const key = `assistant-material-draft:fixture-tenant:fixture-user:${projectId}`;
  const attempt = {
    id: "6d1f0000-0000-4000-8000-0000000000a1", projectId, technicianId: null, neededOn: null, urgent: false,
    lines: [{ productType: "Manchon cuivre", quantity: 4, unit: "u", dimension: null }],
  };
  const workspace = () => <DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Page /></DashboardAssistantWorkspace>;
  const resumeGestures = (card: HTMLElement) => ["Retrouver la demande", "Réessayer l’enregistrement", "Abandonner l’enregistrement"]
    .map((name) => within(card).queryByRole("button", { name }) !== null);

  it("comes back on its own after a reload, with its gestures, and sends nothing without one", async () => {
    const user = userEvent.setup();
    const lookup = vi.spyOn(globalThis, "fetch");
    sessionStorage.setItem(key, JSON.stringify(attempt));
    render(workspace());
    await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
    const card = await screen.findByRole("form", DRAFT);
    expect(within(card).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Manchon cuivre4u"]);
    expect(resumeGestures(card)).toEqual([true, true, true]);
    // No way to leave it unresolved: only finding, resending or abandoning ends it.
    expect(within(card).queryByRole("button", { name: "Fermer" })).not.toBeInTheDocument();
    expect(saveAssistantMaterialFromPage).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockRestore();
  });

  it("comes back on returning to the affaire, and the abandon frees the next dictation", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(key, JSON.stringify(attempt));
    visit("/dashboard/affaires");
    const { rerender } = render(workspace());
    await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
    expect(screen.queryByRole("form", DRAFT)).not.toBeInTheDocument();

    visit(MATERIALS);
    rerender(workspace());
    const card = await screen.findByRole("form", DRAFT);
    expect(resumeGestures(card)).toEqual([true, true, true]);

    // A question that arrives meanwhile is refused for this save, whose card is already there.
    await user.click(screen.getByRole("button", { name: "Dicter la demande" }));
    expect(screen.getByRole("status", { name: "Dictée ouverte" })).toHaveTextContent("false");
    expect(within(card).getByRole("status")).toHaveTextContent(PENDING);

    await user.click(within(card).getByRole("button", { name: "Abandonner l’enregistrement" }));
    expect(screen.queryByRole("form", DRAFT)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dicter la demande" }));
    expect(await screen.findByRole("form", DRAFT)).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Dictée ouverte" })).toHaveTextContent("true");
    expect(saveAssistantMaterialFromPage).not.toHaveBeenCalled();
  });
});

it("marks saved only the draft whose save ended, not the one opened since on another affaire", async () => {
  const user = userEvent.setup();
  let finish: (value: { ok: true; data: string }) => void = () => {};
  vi.mocked(saveAssistantMaterialFromPage).mockImplementationOnce((_owner, form) => new Promise((resolve) => {
    finish = () => resolve({ ok: true, data: (form as { id: string }).id });
  }));
  const workspace = () => <DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Page /></DashboardAssistantWorkspace>;
  const { rerender } = render(workspace());
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  await user.click(await screen.findByRole("button", { name: "Dicter la demande" }));
  const first = await screen.findByRole("form", DRAFT);
  await within(first).findByRole("option", { name: "L. Martin" });
  await user.click(within(first).getByRole("button", { name: /^Ligne 2 :/ }));
  await user.click(within(first).getByRole("button", { name: "Marquer la quantité vérifiée" }));
  await user.click(within(first).getByRole("button", { name: "Enregistrer le brouillon" }));

  // While A saves, the member goes to affaire B and dictates there, then corrects B's draft.
  const other = "6d1f0000-0000-4000-8000-000000000009";
  visit(`/dashboard/affaires/${other}/demandes-materiel`);
  rerender(workspace());
  await user.click(screen.getByRole("button", { name: "Dicter la demande" }));
  const second = await screen.findByRole("form", DRAFT);
  await within(second).findByRole("option", { name: "L. Martin" });
  await user.click(within(second).getByRole("button", { name: /^Ligne 2 :/ }));
  const quantity = within(within(second).getByRole("group", { name: "Ligne 2" })).getByRole("textbox", { name: "Quantité" });
  await user.clear(quantity);
  await user.type(quantity, "9");

  finish({ ok: true, data: "" });
  await waitFor(() => expect(sessionStorage.length).toBe(0));
  await user.click(screen.getByRole("button", { name: "Lire la raison du refus" }));
  expect(screen.getByRole("status", { name: "Raison du refus" })).toHaveTextContent("open");
  await user.click(screen.getByRole("button", { name: "Dicter la demande" }));
  expect(screen.getByRole("status", { name: "Dictée ouverte" })).toHaveTextContent("false");
  expect(within(screen.getByRole("form", DRAFT)).getByRole("button", { name: /^Ligne 2 :/ })).toHaveTextContent("69u");
});

it("sends a request once, and shows it saved, when the card is drawn in another conversation during and after its save", async () => {
  const user = userEvent.setup();
  let answer: (value: { ok: true; data: string }) => void = () => {};
  vi.mocked(saveAssistantMaterialFromPage).mockImplementationOnce((_owner, form) => new Promise((resolve) => {
    answer = () => resolve({ ok: true, data: (form as { id: string }).id });
  }));
  render(<DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Page /></DashboardAssistantWorkspace>);
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  await user.click(await screen.findByRole("button", { name: "Dicter la demande" }));
  const draft = await screen.findByRole("form", DRAFT);
  await within(draft).findByRole("option", { name: "L. Martin" });
  await user.click(within(draft).getByRole("button", { name: /^Ligne 2 :/ }));
  await user.click(within(draft).getByRole("button", { name: "Marquer la quantité vérifiée" }));
  await user.click(within(draft).getByRole("button", { name: "Enregistrer le brouillon" }));
  const [[, sent]] = vi.mocked(saveAssistantMaterialFromPage).mock.calls;
  const { id } = sent as { id: string };

  await user.click(screen.getByRole("button", { name: "Changer de conversation" }));
  expect(await screen.findByRole("button", { name: "Retrouver la demande" })).toBeVisible();
  answer({ ok: true, data: id });
  const opened = await screen.findByRole("link", { name: "Ouvrir la demande" });
  expect(opened).toHaveAttribute("href", expect.stringMatching(new RegExp(`/${id}$`)));

  await user.click(screen.getByRole("button", { name: "Changer de conversation" }));
  expect(await screen.findByRole("link", { name: "Ouvrir la demande" })).toHaveAttribute("href", expect.stringMatching(new RegExp(`/${id}$`)));
  expect(screen.queryByRole("button", { name: /Enregistrer le brouillon|Réessayer l’enregistrement/ })).not.toBeInTheDocument();
  expect(vi.mocked(saveAssistantMaterialFromPage).mock.calls.map(([, form]) => (form as { id: string }).id)).toEqual([id]);
});
