import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useContext } from "react";
import { expect, it, vi } from "vitest";

import type { AssistantMaterialDraft } from "@/lib/assistant/workflow-contract";

import DashboardAssistantWorkspace from "./DashboardAssistantWorkspace";
import { useDashboardAssistant } from "./dock-context";
import { AssistantInteractionContext } from "./interaction-context";

const projectId = "6d1f0000-0000-4000-8000-000000000001";
const martin = { id: "6d1f0000-0000-4000-8000-000000000002", name: "L. Martin" };
vi.mock("next/navigation", () => ({
  usePathname: () => `/dashboard/affaires/${projectId}/demandes-materiel`,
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
    return <div hidden={!visible}>
      <div role="log" aria-label="Conversation">
        <p>Question précédente</p>
        <div ref={slot} />
      </div>
      <textarea aria-label="Votre message à l’assistant" />
      <button type="button" onClick={() => interaction?.showWorkflow(dictated)}>Dicter la demande</button>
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
  expect(within(draft).getByRole("button", { name: "Enregistrer le brouillon" })).toBeDisabled();

  await user.click(screen.getByRole("button", { name: "Dicter la demande" }));
  expect(within(draft).getByRole("status")).toHaveTextContent("Terminez ce brouillon avant de reformuler la nouvelle demande.");
  expect(within(draft).getByRole("button", { name: /^Ligne 2 :/ })).toHaveTextContent("68u");

  await user.click(within(draft).getByRole("button", { name: "Abandonner" }));
  expect(draft).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Votre message à l’assistant" })).toHaveFocus());
});
