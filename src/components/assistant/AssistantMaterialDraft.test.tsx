import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";

import type { AssistantMaterialDraft as MaterialDraft } from "@/lib/assistant/workflow-contract";

import AssistantMaterialDraft from "./AssistantMaterialDraft";

const mocks = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({
  loadAssistantMaterialTechnicians: mocks.load,
  saveAssistantMaterialFromPage: mocks.save,
}));

const owner = { tenantId: crypto.randomUUID(), userId: crypto.randomUUID() };
const projectId = crypto.randomUUID();
const technicianId = crypto.randomUUID();
const workflow: MaterialDraft = { kind: "material", projectId, fields: {
  productType: "Coude", quantity: 12, unit: "pièce", dimension: "DN 50", neededOn: null, sourceText: "Douze coudes DN 50",
} };

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  sessionStorage.clear();
});

function openDraft(proposal = workflow, technicians = [{ id: technicianId, name: "Alex Martin" }]) {
  mocks.load.mockResolvedValue({ ok: true, data: { projectName: "Affaire fictive", technicians } });
  return render(<SWRConfig value={{ provider: () => new Map() }}>
    <AssistantMaterialDraft owner={owner} workflow={proposal} onClose={vi.fn()} />
  </SWRConfig>);
}

async function confirmDraft() {
  const user = userEvent.setup();
  await screen.findByRole("option", { name: "Alex Martin" });
  await user.selectOptions(screen.getByRole("combobox", { name: "Technicien" }), technicianId);
  await user.click(screen.getByRole("button", { name: "Enregistrer le brouillon" }));
}

it("does not submit a draft without a kept confirmation ID", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Unavailable", "QuotaExceededError"); });
  openDraft();
  await confirmDraft();

  expect(screen.getByRole("alert")).toHaveTextContent("Le stockage de session est indisponible");
  expect(mocks.save).not.toHaveBeenCalled();
});

it("restores and retries the confirmed edits after reopening an interrupted save", async () => {
  const user = userEvent.setup();
  mocks.save.mockResolvedValueOnce({ ok: false, unconfirmed: true, message: "Enregistrement non confirmé." });
  const first = openDraft();
  await screen.findByRole("option", { name: "Alex Martin" });
  await user.selectOptions(screen.getByRole("combobox", { name: "Technicien" }), technicianId);
  await user.clear(screen.getByRole("textbox", { name: "Quantité" }));
  await user.type(screen.getByRole("textbox", { name: "Quantité" }), "14,5");
  await user.clear(screen.getByRole("textbox", { name: "Dimension" }));
  await user.type(screen.getByRole("textbox", { name: "Dimension" }), "DN 63");
  await user.click(screen.getByRole("button", { name: "Enregistrer le brouillon" }));
  expect(await screen.findByRole("button", { name: "Retrouver la demande" })).toBeVisible();
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith(owner, {
    id: expect.any(String), projectId, technicianId, productType: "Coude", quantity: 14.5, unit: "pièce",
    dimension: "DN 63", neededOn: null,
  });
  const confirmed = mocks.save.mock.calls[0];
  const stored = sessionStorage.getItem(`assistant-material-draft:${owner.tenantId}:${owner.userId}:${projectId}`);
  expect(JSON.parse(stored ?? "null")).toEqual(confirmed[1]);
  first.unmount();

  mocks.save.mockImplementationOnce(async (_owner, form: { id: string }) => ({ ok: true, data: form.id }));
  const reopened = openDraft({ ...workflow, fields: {
    ...workflow.fields, productType: "Vanne", quantity: 2, sourceText: "Deux vannes",
  } });
  await screen.findByRole("option", { name: "Alex Martin" });
  expect(screen.getByRole("combobox", { name: "Technicien" })).toHaveValue(technicianId);
  expect(screen.getByRole("textbox", { name: "Article" })).toHaveValue("Coude");
  expect(screen.getByRole("textbox", { name: "Quantité" })).toHaveValue("14,5");
  expect(screen.getByRole("textbox", { name: "Quantité" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Dimension" })).toHaveValue("DN 63");
  expect(screen.queryByText("Douze coudes DN 50")).not.toBeInTheDocument();
  expect(screen.queryByText("Deux vannes")).not.toBeInTheDocument();
  expect(mocks.save).toHaveBeenCalledTimes(1);

  await user.click(screen.getByRole("button", { name: "Réessayer l’enregistrement" }));
  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(mocks.save.mock.calls[1]).toEqual(confirmed);
  reopened.unmount();

  openDraft();
  expect(screen.getByRole("button", { name: "Enregistrer le brouillon" })).toBeVisible();
});

it("lets the user replace an unavailable technician after verifying a missing request", async () => {
  mocks.save.mockResolvedValueOnce({ ok: false, unconfirmed: true, message: "Enregistrement non confirmé." });
  const first = openDraft();
  await confirmDraft();
  const confirmed = mocks.save.mock.calls[0][1];
  first.unmount();

  const replacement = { id: crypto.randomUUID(), name: "Camille Richard" };
  const lookup = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 404 }));
  mocks.save.mockImplementationOnce(async (_owner, form: { id: string }) => ({ ok: true, data: form.id }));
  openDraft(workflow, [replacement]);

  const user = userEvent.setup();
  await screen.findByRole("option", { name: replacement.name });
  const technician = screen.getByRole("combobox", { name: "Technicien" });
  expect(technician).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Retrouver la demande" }));
  await user.click(await screen.findByRole("button", { name: "Corriger le brouillon" }));
  expect(lookup).toHaveBeenCalledExactlyOnceWith(
    `/api/affaires/${projectId}/material-requests/${confirmed.id}`, { cache: "no-store" },
  );
  expect(technician).toBeEnabled();

  await user.selectOptions(technician, replacement.id);
  expect(mocks.save).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Enregistrer le brouillon" }));
  expect(mocks.save).toHaveBeenNthCalledWith(2, owner, { ...confirmed, technicianId: replacement.id });
});
