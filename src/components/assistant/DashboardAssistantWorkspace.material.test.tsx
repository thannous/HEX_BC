import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useContext, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AssistantMaterialCorrection, AssistantMaterialDraft, AssistantWorkflow } from "@/lib/assistant/workflow-contract";

import { readAssistantCctpFromPage, saveAssistantMaterialFromPage } from "@/app/dashboard/_actions/assistant-workflows";

import DashboardAssistantWorkspace from "./DashboardAssistantWorkspace";
import { useDashboardAssistant } from "./dock-context";
import { AssistantInteractionContext } from "./interaction-context";

const projectId = "6d1f0000-0000-4000-8000-000000000001";
const martin = { id: "6d1f0000-0000-4000-8000-000000000002", name: "L. Martin" };
const route = vi.hoisted(() => ({ path: "" }));
/** What the conversation receives from the page: how a question reads the draft, and how an answer reaches it. */
const harness = vi.hoisted(() => ({ interaction: null as null | import("react").ContextType<typeof import("./interaction-context").AssistantInteractionContext>,
  /** When set, the conversation offers no place for the card: it is presented but not drawn. */
  slotless: false }));
vi.mock("./AssistantCctpReview", () => ({ default: () => <div role="dialog" aria-label="Revue du CCTP" /> }));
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
vi.mock("./AssistantConversation", () => ({
  default: function Conversation({ visible, onCollapse }: { visible: boolean; onCollapse(): void }) {
    const interaction = useContext(AssistantInteractionContext);
    harness.interaction = interaction;
    const register = interaction?.materialCardSlot;
    const slot = useCallback((element: HTMLElement | null) => register?.(element), [register]);
    const [opened, setOpened] = useState("");
    const [reason, setReason] = useState("");
    // Drawing the card in another conversation: a new element where it ends, so the card is mounted again.
    const [drawing, setDrawing] = useState(0);
    return <div hidden={!visible}>
      <button type="button" onClick={onCollapse}>Réduire l&apos;assistant</button>
      <div role="log" aria-label="Conversation">
        <p>Question précédente</p>
        <div key={drawing} ref={harness.slotless ? undefined : slot} />
      </div>
      <textarea aria-label="Votre message à l'assistant" />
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
afterEach(() => {
  sessionStorage.clear();
  harness.slotless = false;
});

function Page() {
  const dock = useDashboardAssistant();
  return <div ref={dock?.setShellTarget} />;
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

  await user.click(screen.getByRole("button", { name: "Réduire l'assistant" }));
  expect(chatbox).not.toBeVisible();
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  expect(within(draft).getByRole("button", { name: /^Ligne 2 :/ })).toHaveTextContent("68u");
  expect(within(draft).getByRole("button", { name: "Enregistrer le brouillon" })).toBeEnabled();

  await user.click(screen.getByRole("button", { name: "Dicter la demande" }));
  expect(within(draft).getByRole("status")).toHaveTextContent("Terminez ce brouillon avant de reformuler la nouvelle demande.");
  expect(within(draft).getByRole("button", { name: /^Ligne 2 :/ })).toHaveTextContent("68u");

  await user.click(within(draft).getByRole("button", { name: "Abandonner" }));
  expect(draft).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Votre message à l'assistant" })).toHaveFocus());
});

const DRAFT = { name: "Brouillon de demande de matériel" };
const PENDING = "Votre nouvelle demande n'a pas été ouverte : un enregistrement précédent attend. Retrouvez la demande ou abandonnez l'enregistrement d'abord.";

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

  await user.click(within(draft).getByRole("button", { name: "Abandonner l'enregistrement" }));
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
  // The affaire's list of requests, if shown, is told to read itself again.
  const changed: unknown[] = [];
  const listen = (event: Event) => changed.push((event as CustomEvent).detail);
  window.addEventListener("mergeone:material-requests-changed", listen);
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
  window.removeEventListener("mergeone:material-requests-changed", listen);
  expect(changed).toEqual([{ projectId }]);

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
  const resumeGestures = (card: HTMLElement) => ["Retrouver la demande", "Réessayer l'enregistrement", "Abandonner l'enregistrement"]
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

    await user.click(within(card).getByRole("button", { name: "Abandonner l'enregistrement" }));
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
  expect(screen.queryByRole("button", { name: /Enregistrer le brouillon|Réessayer l'enregistrement/ })).not.toBeInTheDocument();
  expect(vi.mocked(saveAssistantMaterialFromPage).mock.calls.map(([, form]) => (form as { id: string }).id)).toEqual([id]);
});

// TI-744 (corrections): a correction said or written while the draft is open reaches the card through the page.
describe("a correction of the open draft", () => {
  const workspace = () => <DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Page /></DashboardAssistantWorkspace>;
  /** The draft as a question carries it now, and a correction the server would send back for it. */
  const view = () => harness.interaction!.materialDraftView!()!;
  const correction = (seen: ReturnType<typeof view>, operations: AssistantMaterialCorrection["operations"]): AssistantMaterialCorrection =>
    ({ kind: "material_correction", projectId, seen, operations });
  const deliver = (sent: AssistantMaterialCorrection) => {
    let taken = false;
    act(() => { taken = harness.interaction!.showWorkflow(sent); });
    return taken;
  };
  const report = (draft: HTMLElement) => draft.querySelector("[data-correction-report]")?.textContent;
  async function openDraft(user: ReturnType<typeof userEvent.setup>) {
    render(workspace());
    await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
    await user.click(await screen.findByRole("button", { name: "Dicter la demande" }));
    const draft = await screen.findByRole("form", DRAFT);
    await within(draft).findByRole("option", { name: "L. Martin" });
    return draft;
  }

  it("changes the line the member saw, marks it, says what changed, keeps the focus where it was and saves nothing", async () => {
    const user = userEvent.setup();
    const draft = await openDraft(user);
    expect(within(draft).getByText("Dites « la deuxième, c'est 8 » pour corriger, « ajoute… » pour une ligne de plus.")).toBeVisible();
    const seen = view();
    expect(seen.lines.map(({ productType }) => productType)).toEqual(["Coude cuivre", "Vanne à sphère"]);
    const composer = screen.getByRole("textbox", { name: "Votre message à l'assistant" });
    composer.focus();

    expect(deliver(correction(seen, [{ type: "modify", lineId: seen.lines[1].id, quantity: { value: 8, check: "found" } }]))).toBe(true);
    const second = within(draft).getByRole("button", { name: /^Ligne 2 :/ });
    expect(second).toHaveAccessibleName("Ligne 2 : Vanne à sphère, modifiée");
    expect(second).toHaveTextContent("Vanne à sphèreModifiéeDN 5068u");
    expect(within(draft).getByRole("button", { name: /^Ligne 1 :/ })).toHaveAccessibleName("Ligne 1 : Coude cuivre");
    expect(report(draft)).toBe("Correction appliquée - ligne 2 : quantité 8.");
    expect(composer).toHaveFocus();
    // Said in digits, the 8 is the member's: the save waits for nothing.
    expect(within(draft).getByRole("button", { name: "Enregistrer le brouillon" })).toBeEnabled();
    expect(saveAssistantMaterialFromPage).not.toHaveBeenCalled();

    // Drawn in another conversation, the card shows the corrected draft.
    await user.click(screen.getByRole("button", { name: "Changer de conversation" }));
    const drawn = await screen.findByRole("form", DRAFT);
    expect(within(drawn).getByRole("button", { name: /^Ligne 2 :/ })).toHaveTextContent("68u");
  });

  it("refuses a correction of the line the member is typing in, which stays open with what they typed", async () => {
    const user = userEvent.setup();
    const draft = await openDraft(user);
    const seen = view();
    await user.click(within(draft).getByRole("button", { name: /^Ligne 2 :/ }));
    const quantity = within(within(draft).getByRole("group", { name: "Ligne 2" })).getByRole("textbox", { name: "Quantité" });
    await user.clear(quantity);
    await user.type(quantity, "7");

    expect(deliver(correction(seen, [{ type: "modify", lineId: seen.lines[1].id, quantity: { value: 8, check: "found" } }]))).toBe(false);
    expect(quantity).toHaveFocus();
    expect(quantity).toHaveValue("7");
    expect(report(draft)).toBe("Rien n'a changé : la ligne 2 est ouverte en modification. Refermez-la, puis redites la correction.");
  });

  it("refuses a correction asked before the member removed a line, and one arriving while the draft saves", async () => {
    const user = userEvent.setup();
    let finish: (value: { ok: true; data: string }) => void = () => {};
    vi.mocked(saveAssistantMaterialFromPage).mockImplementationOnce((_owner, form) => new Promise((resolve) => {
      finish = () => resolve({ ok: true, data: (form as { id: string }).id });
    }));
    const draft = await openDraft(user);
    const seen = view();
    await user.click(within(draft).getByRole("button", { name: /^Ligne 1 :/ }));
    await user.click(within(draft).getByRole("button", { name: "Retirer la ligne" }));
    expect(deliver(correction(seen, [{ type: "modify", lineId: seen.lines[1].id, quantity: { value: 8, check: "found" } }]))).toBe(false);
    expect(report(draft)).toBe("Rien n'a changé : le brouillon a changé depuis la demande. Redites la correction.");
    expect(within(draft).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Vanne à sphèreÀ vérifierDN 506u"]);

    const now = view();
    await user.click(within(draft).getByRole("button", { name: /^Ligne 1 :/ }));
    await user.click(within(draft).getByRole("button", { name: "Marquer la quantité vérifiée" }));
    await user.click(within(draft).getByRole("button", { name: "Enregistrer le brouillon" }));
    // While the save is under way, the page offers no draft to correct and applies none.
    expect(harness.interaction!.materialDraftView!()).toBeUndefined();
    expect(deliver(correction(now, [{ type: "remove", lineId: now.lines[0].id }]))).toBe(false);
    expect(report(draft)).toContain("un enregistrement de ce brouillon est en cours ou attend");
    finish({ ok: true, data: "" });
    expect(await screen.findByRole("link", { name: "Ouvrir la demande" })).toBeVisible();
    // Saved, the card says the correction is not in the request, and points to no gesture it no longer has.
    expect([...document.querySelectorAll("[data-correction-report]")].map((zone) => zone.textContent)).toEqual([
      "La dernière correction demandée n'a pas été appliquée : la demande enregistrée ne la contient pas. Pour la faire, ouvrez la demande.",
    ]);
    expect(vi.mocked(saveAssistantMaterialFromPage).mock.calls.map(([, form]) => (form as { lines: unknown[] }).lines)).toEqual([[
      { productType: "Vanne à sphère", quantity: 6, unit: "u", dimension: "DN 50" },
    ]]);
  });

  it("keeps to check an added line whose quantity was not said in digits, and the save waits for the member", async () => {
    const user = userEvent.setup();
    const draft = await openDraft(user);
    // The valve's doubt lifted: only the line added waits.
    await user.click(within(draft).getByRole("button", { name: /^Ligne 2 :/ }));
    await user.click(within(draft).getByRole("button", { name: "Marquer la quantité vérifiée" }));
    await user.click(within(draft).getByRole("button", { name: /^Ligne 2 :/ }));
    expect(within(draft).getByRole("button", { name: "Enregistrer le brouillon" })).toBeEnabled();
    // « ajoute quatre tés » : four, written in words.
    expect(deliver(correction(view(), [{ type: "add", line: {
      productType: "Té cuivre", quantity: 4, unit: "u", dimension: null, check: { quantity: "not_found", dimension: "none" },
    } }]))).toBe(true);
    expect(within(draft).getByRole("button", { name: /^Ligne 3 :/ })).toHaveAccessibleName("Ligne 3 : Té cuivre, à vérifier, ajoutée");
    expect(within(draft).getByRole("button", { name: "Enregistrer le brouillon" })).toBeDisabled();
    expect(within(draft).getByText("Avant d'enregistrer : 1 ligne à vérifier.")).toBeVisible();
    expect(saveAssistantMaterialFromPage).not.toHaveBeenCalled();
  });

  it("applies nothing from a page that does not show the draft, nor once a save of this affaire waits in the tab", async () => {
    const user = userEvent.setup();
    const { rerender } = render(workspace());
    await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
    await user.click(await screen.findByRole("button", { name: "Dicter la demande" }));
    const draft = await screen.findByRole("form", DRAFT);
    await within(draft).findByRole("option", { name: "L. Martin" });
    const seen = view();
    const eight = correction(seen, [{ type: "modify", lineId: seen.lines[1].id, quantity: { value: 8, check: "found" } }]);
    const second = () => within(screen.getByRole("form", DRAFT)).getByRole("button", { name: /^Ligne 2 :/ });

    // On one request of the affaire, the draft is kept but is not this page's: a late answer changes nothing.
    visit(`${MATERIALS}/6d1f0000-0000-4000-8000-0000000000d1`);
    rerender(workspace());
    expect(deliver(eight)).toBe(false);
    visit(MATERIALS);
    rerender(workspace());
    expect(second()).toHaveAccessibleName("Ligne 2 : Vanne à sphère, à vérifier");
    expect(report(screen.getByRole("form", DRAFT))).toBe("");

    // A save of this affaire already waits in the tab, its card not told yet: nothing applies, the card says why.
    sessionStorage.setItem(`assistant-material-draft:fixture-tenant:fixture-user:${projectId}`, JSON.stringify({
      id: "6d1f0000-0000-4000-8000-0000000000a3", projectId, technicianId: martin.id, neededOn: null, urgent: true,
      lines: [{ productType: "Coude cuivre", quantity: 12, unit: "u", dimension: "42" }],
    }));
    expect(deliver(eight)).toBe(false);
    expect(report(screen.getByRole("form", DRAFT))).toContain("un enregistrement de ce brouillon est en cours ou attend");
    expect(second()).toHaveAccessibleName("Ligne 2 : Vanne à sphère, à vérifier");
    expect(saveAssistantMaterialFromPage).not.toHaveBeenCalled();
  });

  it("starts a card not drawn yet as it would be drawn: a late correction reaching an earlier save's card keeps that save", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(`assistant-material-draft:fixture-tenant:fixture-user:${projectId}`, JSON.stringify({
      id: "6d1f0000-0000-4000-8000-0000000000a4", projectId, technicianId: null, neededOn: null, urgent: false,
      lines: [{ productType: "Manchon cuivre", quantity: 4, unit: "u", dimension: null }],
    }));
    harness.slotless = true;
    render(workspace());
    await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
    await screen.findByRole("button", { name: "Dicter la demande" });
    expect(screen.queryByRole("form", DRAFT)).not.toBeInTheDocument();
    // An answer about a draft replaced since reaches the card of recovery before it is drawn.
    expect(deliver(correction({ id: "6d1f0000-0000-4000-8000-0000000000c9", lines: [{ id: 0, productType: "Coude cuivre" }] },
      [{ type: "remove", lineId: 0 }]))).toBe(false);

    harness.slotless = false;
    await user.click(screen.getByRole("button", { name: "Changer de conversation" }));
    const card = await screen.findByRole("form", DRAFT);
    expect(within(card).getByRole("button", { name: "Retrouver la demande" })).toBeVisible();
    expect(within(card).queryByRole("button", { name: "Enregistrer le brouillon" })).not.toBeInTheDocument();
    expect(within(card).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Manchon cuivre4u"]);
    expect(saveAssistantMaterialFromPage).not.toHaveBeenCalled();
  });

  it("hands the focus to the next line when a correction removes the line that held it", async () => {
    const user = userEvent.setup();
    const draft = await openDraft(user);
    const seen = view();
    within(draft).getByRole("button", { name: /^Ligne 1 :/ }).focus();
    expect(deliver(correction(seen, [{ type: "remove", lineId: seen.lines[0].id }]))).toBe(true);
    await waitFor(() => expect(within(draft).getByRole("button", { name: /^Ligne 1 :/ })).toHaveFocus());
    expect(within(draft).getByRole("button", { name: /^Ligne 1 :/ })).toHaveAccessibleName("Ligne 1 : Vanne à sphère, à vérifier");
    expect(report(draft)).toBe("Correction appliquée - ligne 1 retirée : Coude cuivre.");
  });

  it("tells who follows the page when the draft it would correct changes, opens or is settled", async () => {
    const user = userEvent.setup();
    vi.mocked(saveAssistantMaterialFromPage).mockImplementation(async (_owner, form) => ({ ok: true, data: (form as { id: string }).id }));
    render(workspace());
    await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
    await screen.findByRole("button", { name: "Dicter la demande" });
    const states: string[] = [];
    const follow = () => {
      const state = JSON.stringify([harness.interaction!.materialDraftBlocked!() ?? null, harness.interaction!.materialDraftView!()?.lines ?? null]);
      if (states.at(-1) !== state) states.push(state);
    };
    const stop = harness.interaction!.subscribeMaterialDraft!(follow);
    follow();
    await user.click(screen.getByRole("button", { name: "Dicter la demande" }));
    const draft = await screen.findByRole("form", DRAFT);
    await within(draft).findByRole("option", { name: "L. Martin" });
    await user.click(within(draft).getByRole("button", { name: /^Ligne 2 :/ }));
    const article = within(within(draft).getByRole("group", { name: "Ligne 2" })).getByRole("textbox", { name: "Article" });
    await user.clear(article);
    await user.type(article, "Robinet");
    await user.click(within(draft).getByRole("button", { name: "Marquer la quantité vérifiée" }));
    await user.click(within(draft).getByRole("button", { name: "Enregistrer le brouillon" }));
    await screen.findByRole("link", { name: "Ouvrir la demande" });
    stop();
    const lines = (second: string) => [{ id: 0, productType: "Coude cuivre" }, { id: 1, productType: second }];
    expect(states.map((state) => JSON.parse(state))).toEqual([
      [null, null],
      ["open", lines("Vanne à sphère")],
      ["open", lines("")],
      ...["R", "Ro", "Rob", "Robi", "Robin", "Robine", "Robinet"].map((typed) => ["open", lines(typed)]),
      ["pending", null],
      [null, null],
    ]);
  });
});

it("lets an earlier save's card come back when a CCTP review was shown on an estimate meanwhile", async () => {
  const user = userEvent.setup();
  vi.mocked(readAssistantCctpFromPage).mockResolvedValue({ ok: false, message: "Lecture refusée." });
  const key = `assistant-material-draft:fixture-tenant:fixture-user:${projectId}`;
  sessionStorage.setItem(key, JSON.stringify({
    id: "6d1f0000-0000-4000-8000-0000000000a2", projectId, technicianId: null, neededOn: null, urgent: false,
    lines: [{ productType: "Manchon cuivre", quantity: 4, unit: "u", dimension: null }],
  }));
  const workspace = () => <DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Page /></DashboardAssistantWorkspace>;
  const { rerender } = render(workspace());
  await user.click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  expect(await screen.findByRole("button", { name: "Retrouver la demande" })).toBeVisible();

  const versionId = "6d1f0000-0000-4000-8000-0000000000e1";
  visit(`/dashboard/estimates/${versionId}/edit`);
  rerender(workspace());
  act(() => { harness.interaction!.showWorkflow({ kind: "cctp", versionId, report: { items: [], nextAfterId: null, canDecide: true }, openFirst: false }); });
  expect(await screen.findByRole("dialog", { name: "Revue du CCTP" })).toBeInTheDocument();

  visit(MATERIALS);
  rerender(workspace());
  const card = await screen.findByRole("form", DRAFT);
  expect(within(card).getByRole("button", { name: "Retrouver la demande" })).toBeVisible();
  expect(within(card).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Manchon cuivre4u"]);
});

// TI-741: an item template's request of the written assistant or of the voice runs on the page that declared it, and on
// no other page; the editor a question carries is that page's own.
it("hands an item template's request to the page that declared it, on that page only", async () => {
  const run = vi.fn(() => true);
  const templateId = "6d1f0000-0000-4000-8000-0000000000f1";
  const editorId = "6d1f0000-0000-4000-8000-0000000000f2";
  function TemplatesPage() {
    const register = useDashboardAssistant()?.registerItemTemplatePage;
    useEffect(() => register?.({ pathname: "/dashboard/takeoff/gabarits", editor: () => ({ templateId, editorId }), run }), [register]);
    return null;
  }
  const lines: AssistantWorkflow = { kind: "item_template_lines", templateId, editorId, postes: [{ designation: "Tube PER 16" }] };
  const workspace = () => <DashboardAssistantWorkspace userId="fixture-user" tenantId="fixture-tenant"><Page /><TemplatesPage /></DashboardAssistantWorkspace>;
  visit("/dashboard/takeoff/gabarits");
  const { rerender } = render(workspace());
  await userEvent.setup().click(screen.getByRole("button", { name: "Assistant MergeOne" }));
  await waitFor(() => expect(harness.interaction?.itemTemplateEditor?.()).toEqual({ templateId, editorId }));
  let shown: boolean | undefined;
  act(() => { shown = harness.interaction!.showWorkflow(lines); });
  expect(shown).toBe(true);
  expect(run).toHaveBeenCalledExactlyOnceWith(lines);

  visit(MATERIALS);
  rerender(workspace());
  await waitFor(() => expect(harness.interaction?.itemTemplateEditor?.()).toBeUndefined());
  act(() => { shown = harness.interaction!.showWorkflow(lines); });
  expect(shown).toBe(false);
  expect(run).toHaveBeenCalledTimes(1);
});
