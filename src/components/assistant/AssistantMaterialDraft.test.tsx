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

function openDraft() {
  mocks.load.mockResolvedValue({ ok: true, data: { projectName: "Affaire fictive", technicians: [{ id: technicianId, name: "Alex Martin" }] } });
  return render(<SWRConfig value={{ provider: () => new Map() }}>
    <AssistantMaterialDraft owner={owner} workflow={workflow} onClose={vi.fn()} />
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

it("resubmits the same confirmation after an unconfirmed save and reopening the draft", async () => {
  mocks.save.mockResolvedValueOnce({ ok: false, unconfirmed: true, message: "Enregistrement non confirmé." });
  const first = openDraft();
  await confirmDraft();
  expect(await screen.findByRole("button", { name: "Retrouver la demande" })).toBeVisible();
  expect(mocks.save).toHaveBeenCalledTimes(1);
  first.unmount();

  mocks.save.mockImplementationOnce(async (_owner, form: { id: string }) => ({ ok: true, data: form.id }));
  openDraft();
  expect(screen.getByRole("button", { name: "Retrouver la demande" })).toBeVisible();
  await confirmDraft();
  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(mocks.save.mock.calls[1]).toEqual(mocks.save.mock.calls[0]);
});
