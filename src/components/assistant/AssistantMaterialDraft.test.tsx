import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AssistantMaterialDraft as MaterialDraft } from "@/lib/assistant/workflow-contract";

import AssistantMaterialDraft from "./AssistantMaterialDraft";

const mocks = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock("@/app/dashboard/_actions/assistant-workflows", () => ({
  loadAssistantMaterialTechnicians: mocks.load,
  saveAssistantMaterialFromPage: mocks.save,
}));

const owner = { tenantId: crypto.randomUUID(), userId: crypto.randomUUID() };
const projectId = crypto.randomUUID();
const martin = { id: crypto.randomUUID(), name: "L. Martin" };
const richard = { id: crypto.randomUUID(), name: "Camille Richard" };
const found = { quantity: "found", dimension: "found" } as const;
const workflow: MaterialDraft = { kind: "material", projectId, draft: {
  lines: [
    { productType: "Coude cuivre", quantity: 12, unit: "u", dimension: "42", check: found },
    { productType: "Vanne à sphère", quantity: 6, unit: "u", dimension: "DN 50", check: { quantity: "not_found", dimension: "found" } },
    { productType: "Tube cuivre", quantity: 30, unit: "m", dimension: "42×1,5", check: found },
  ],
  urgent: true, neededOn: "2026-12-03", technicianId: martin.id, technicianName: "L. Martin",
} };
const receiptKey = `assistant-material-draft:${owner.tenantId}:${owner.userId}:${projectId}`;

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  sessionStorage.clear();
});

function openDraft(proposal = workflow, technicians = [martin, richard]) {
  mocks.load.mockResolvedValue({ ok: true, data: { projectName: "Affaire fictive", technicians } });
  const onSaved = vi.fn();
  const view = render(<SWRConfig value={{ provider: () => new Map() }}>
    <AssistantMaterialDraft owner={owner} workflow={proposal} onClose={vi.fn()} onSaved={onSaved} />
  </SWRConfig>);
  return { ...view, onSaved };
}

const saveButton = () => screen.getByRole("button", { name: /Enregistrer le brouillon|Réessayer l’enregistrement/ });
const line = (number: number) => screen.getByRole("button", { name: new RegExp(`^Ligne ${number} :`) });
const fields = (number: number) => screen.getByRole("group", { name: `Ligne ${number}` });

/** Opens line 2 and types 8 as its quantity: the member's own figure. */
async function correctSecondLine(user: ReturnType<typeof userEvent.setup>) {
  await user.click(line(2));
  const quantity = within(fields(2)).getByRole("textbox", { name: "Quantité" });
  await user.clear(quantity);
  await user.type(quantity, "8");
}

it("shows the three dictated lines, and saves them once the line to check is marked checked", async () => {
  const user = userEvent.setup();
  mocks.save.mockImplementation(async (_owner, form: { id: string }) => ({ ok: true, data: form.id }));
  const { onSaved } = openDraft();
  await screen.findByRole("option", { name: "L. Martin" });

  expect(screen.getByRole("combobox", { name: "Technicien" })).toHaveValue(martin.id);
  expect(screen.getByLabelText("Nécessaire le")).toHaveValue("2026-12-03");
  expect(screen.getByRole("combobox", { name: "Urgent" })).toHaveValue("oui");
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Coude cuivre42" + "12u", "Vanne à sphèreÀ vérifierDN 50" + "6u", "Tube cuivre42×1,5" + "30m",
  ]);
  expect(saveButton()).toBeDisabled();
  expect(saveButton()).toHaveAccessibleDescription("Avant d’enregistrer : 1 ligne à vérifier.");
  // The save is the card's one ink action, even while it waits for the check.
  expect([...document.querySelectorAll("[data-variant='primary']")]).toEqual([saveButton()]);

  await user.click(line(2));
  expect(within(fields(2)).getByRole("textbox", { name: "Quantité" })).toHaveValue("6");
  expect(screen.getByText("La quantité « 6 » ne se retrouve pas, en chiffres, dans la demande reçue.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Marquer la quantité vérifiée" }));
  expect(line(2)).toHaveFocus();
  expect(line(2)).toHaveAccessibleName("Ligne 2 : Vanne à sphère");
  expect(saveButton()).toBeEnabled();

  await user.click(saveButton());
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith(owner, {
    id: expect.any(String), projectId, technicianId: martin.id, neededOn: "2026-12-03", urgent: true,
    lines: [
      { productType: "Coude cuivre", quantity: 12, unit: "u", dimension: "42" },
      { productType: "Vanne à sphère", quantity: 6, unit: "u", dimension: "DN 50" },
      { productType: "Tube cuivre", quantity: 30, unit: "m", dimension: "42×1,5" },
    ],
  });
  const { id } = mocks.save.mock.calls[0][1];
  expect(await screen.findByRole("status")).toHaveTextContent("La demande et ses 3 lignes sont enregistrées en brouillon.");
  expect(screen.getByRole("link", { name: "Ouvrir la demande" })).toHaveAttribute("href", expect.stringContaining(`/${projectId}/`));
  expect(screen.getByRole("link", { name: "Ouvrir la demande" })).toHaveAttribute("href", expect.stringMatching(new RegExp(`/${id}$`)));
  expect(screen.getByRole("link", { name: "Ouvrir la demande" })).toHaveFocus();
  expect(onSaved).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem(receiptKey)).toBeNull();
});

it("takes a figure the member typed as checked by them, and blocks an emptied one for its own reason", async () => {
  const user = userEvent.setup();
  openDraft({ ...workflow, draft: { ...workflow.draft, lines: [
    workflow.draft.lines[0],
    workflow.draft.lines[1],
    { productType: "Tube cuivre", quantity: 30, unit: "m", dimension: "40×1", check: { quantity: "found", dimension: "not_found" } },
  ] } });
  await screen.findByRole("option", { name: "L. Martin" });
  expect(saveButton()).toHaveAccessibleDescription("Avant d’enregistrer : 2 lignes à vérifier.");

  await user.click(line(2));
  const quantity = within(fields(2)).getByRole("textbox", { name: "Quantité" });
  await user.clear(quantity);
  expect(line(2)).toHaveAccessibleName("Ligne 2 : Vanne à sphère");
  expect(screen.queryByRole("button", { name: "Marquer la quantité vérifiée" })).not.toBeInTheDocument();
  expect(saveButton()).toHaveAccessibleDescription("Avant d’enregistrer : 1 ligne à vérifier, 1 ligne incomplète.");
  await user.type(quantity, "8");
  expect(saveButton()).toHaveAccessibleDescription("Avant d’enregistrer : 1 ligne à vérifier.");

  await user.click(line(3));
  const dimension = within(fields(3)).getByRole("textbox", { name: "Dimension" });
  await user.clear(dimension);
  await user.type(dimension, "42×1,5");
  expect(line(3)).toHaveAccessibleName("Ligne 3 : Tube cuivre");
  expect(saveButton()).toBeEnabled();
});

describe("a figure the model proposed and the request does not hold", () => {
  const unsure = { ...workflow, draft: { ...workflow.draft, lines: [
    { productType: "Vanne", quantity: 6, unit: "u", dimension: "DN 50", check: { quantity: "not_found", dimension: "not_found" } },
  ] } } satisfies MaterialDraft;
  const quantity = () => within(fields(1)).getByRole("textbox", { name: "Quantité" });
  const dimension = () => within(fields(1)).getByRole("textbox", { name: "Dimension" });

  async function openUnsure(user: ReturnType<typeof userEvent.setup>) {
    openDraft(unsure);
    await screen.findByRole("option", { name: "L. Martin" });
    await user.click(line(1));
  }

  it("stays to check when the member types and erases back to it, in the quantity and in the size", async () => {
    const user = userEvent.setup();
    await openUnsure(user);
    await user.type(quantity(), "0{Backspace}");
    await user.type(dimension(), "x{Backspace}");
    expect(quantity()).toHaveValue("6");
    expect(dimension()).toHaveValue("DN 50");
    expect(line(1)).toHaveAccessibleName("Ligne 1 : Vanne, à vérifier");
    expect(saveButton()).toBeDisabled();
    expect(saveButton()).toHaveAccessibleDescription("Avant d’enregistrer : 1 ligne à vérifier.");
  });

  it("is lifted by another value the member types, and comes back with the proposed value", async () => {
    const user = userEvent.setup();
    await openUnsure(user);
    await user.clear(quantity());
    await user.type(quantity(), "7");
    await user.clear(dimension());
    await user.type(dimension(), "DN 40");
    expect(line(1)).toHaveAccessibleName("Ligne 1 : Vanne");
    expect(saveButton()).toBeEnabled();

    // Back to the model's figure, written otherwise: its doubt is back, the size's stays lifted.
    await user.clear(quantity());
    await user.type(quantity(), "6,0");
    expect(line(1)).toHaveAccessibleName("Ligne 1 : Vanne, à vérifier");
    expect(screen.getByRole("button", { name: "Marquer la quantité vérifiée" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Marquer la dimension vérifiée" })).not.toBeInTheDocument();
    await user.clear(dimension());
    await user.type(dimension(), "dn 50");
    expect(screen.getByRole("button", { name: "Marquer la dimension vérifiée" })).toBeVisible();
    expect(saveButton()).toBeDisabled();
  });

  it("is lifted by the gesture with the value unchanged, and stays lifted while the value stays", async () => {
    const user = userEvent.setup();
    await openUnsure(user);
    await user.click(screen.getByRole("button", { name: "Marquer la quantité vérifiée" }));
    await user.click(screen.getByRole("button", { name: "Marquer la dimension vérifiée" }));
    expect(line(1)).toHaveAccessibleName("Ligne 1 : Vanne");
    await user.type(quantity(), "0{Backspace}");
    await user.type(dimension(), "x{Backspace}");
    expect(line(1)).toHaveAccessibleName("Ligne 1 : Vanne");
    expect(saveButton()).toBeEnabled();
  });
});

it("removes a line with the focus on the next one, adds a line to fill, and blocks the save until it is complete", async () => {
  const user = userEvent.setup();
  openDraft();
  await screen.findByRole("option", { name: "L. Martin" });

  await user.click(line(2));
  await user.click(within(fields(2)).getByRole("button", { name: "Retirer la ligne" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(line(2)).toHaveAccessibleName("Ligne 2 : Tube cuivre");
  expect(line(2)).toHaveFocus();
  expect(saveButton()).toBeEnabled();

  await user.click(screen.getByRole("button", { name: "Ajouter une ligne" }));
  expect(within(fields(3)).getByRole("textbox", { name: "Article" })).toHaveFocus();
  expect(saveButton()).toHaveAccessibleDescription("Avant d’enregistrer : 1 ligne incomplète.");
  await user.type(within(fields(3)).getByRole("textbox", { name: "Article" }), "Té égal");
  await user.type(within(fields(3)).getByRole("textbox", { name: "Quantité" }), "4");
  expect(saveButton()).toBeEnabled();

  await user.click(within(fields(3)).getByRole("button", { name: "Retirer la ligne" }));
  await user.click(line(1));
  await user.click(within(fields(1)).getByRole("button", { name: "Retirer la ligne" }));
  await user.click(line(1));
  await user.click(within(fields(1)).getByRole("button", { name: "Retirer la ligne" }));
  expect(screen.getByRole("button", { name: "Ajouter une ligne" })).toHaveFocus();
  expect(saveButton()).toHaveAccessibleDescription("Ajoutez au moins une ligne.");
});

it("tells the member the name said matched nobody, and saves without a technician", async () => {
  const user = userEvent.setup();
  mocks.save.mockImplementation(async (_owner, form: { id: string }) => ({ ok: true, data: form.id }));
  openDraft({ ...workflow, draft: { ...workflow.draft, technicianId: null, lines: [workflow.draft.lines[0]] } });
  await screen.findByRole("option", { name: "L. Martin" });
  expect(screen.getByText("« L. Martin » ne désigne pas un seul technicien actif : choisissez-le dans la liste.")).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Technicien" })).toHaveValue("");
  await user.click(saveButton());
  expect(mocks.save.mock.calls[0][1]).toMatchObject({ technicianId: null, lines: [{ productType: "Coude cuivre", quantity: 12 }] });
});

it("does not save when Enter is pressed in a field of the request", async () => {
  const user = userEvent.setup();
  openDraft({ ...workflow, draft: { ...workflow.draft, lines: [workflow.draft.lines[0]] } });
  await screen.findByRole("option", { name: "L. Martin" });
  expect(saveButton()).toBeEnabled();
  await user.type(screen.getByLabelText("Nécessaire le"), "{Enter}");
  expect(mocks.save).not.toHaveBeenCalled();
});

it("keeps what the member corrected when the chatbox draws the card in another conversation", async () => {
  const user = userEvent.setup();
  let kept: unknown;
  const memory = { read: () => kept, write: (value: unknown) => { kept = value; } };
  mocks.load.mockResolvedValue({ ok: true, data: { projectName: "Affaire fictive", technicians: [martin, richard] } });
  const draw = () => render(<SWRConfig value={{ provider: () => new Map() }}>
    <AssistantMaterialDraft owner={owner} workflow={workflow} onClose={vi.fn()} memory={memory} />
  </SWRConfig>);
  const first = draw();
  await screen.findByRole("option", { name: "L. Martin" });
  await correctSecondLine(user);
  await user.selectOptions(screen.getByRole("combobox", { name: "Urgent" }), "non");
  first.unmount();

  draw();
  await screen.findByRole("option", { name: "L. Martin" });
  expect(line(2)).toHaveTextContent("68u");
  expect(line(2)).toHaveAccessibleName("Ligne 2 : Vanne à sphère");
  expect(screen.getByRole("combobox", { name: "Urgent" })).toHaveValue("non");
  expect(saveButton()).toBeEnabled();
});

it("reads the technicians again for each card, so a technician prefilled since the last card shows", async () => {
  // One cache for the whole tab, as in the application.
  const cache = new Map();
  const draw = (proposal: MaterialDraft) => render(<SWRConfig value={{ provider: () => cache }}>
    <AssistantMaterialDraft owner={owner} workflow={proposal} onClose={vi.fn()} />
  </SWRConfig>);
  mocks.load.mockResolvedValueOnce({ ok: true, data: { projectName: "Affaire fictive", technicians: [] } });
  const first = draw({ ...workflow, draft: { ...workflow.draft, technicianId: null } });
  expect(await screen.findByRole("option", { name: "Aucun technicien" })).toBeInTheDocument();
  first.unmount();

  mocks.load.mockResolvedValueOnce({ ok: true, data: { projectName: "Affaire fictive", technicians: [martin] } });
  draw(workflow);
  // Never the previous card's list, where the prefilled technician is missing and « Aucun technicien » shows.
  expect(screen.getByRole("combobox", { name: "Technicien" })).toBeDisabled();
  expect(screen.queryByRole("option", { name: "Aucun technicien" })).not.toBeInTheDocument();
  await screen.findByRole("option", { name: "L. Martin" });
  expect(screen.getByRole("combobox", { name: "Technicien" })).toHaveValue(martin.id);
  expect(mocks.load).toHaveBeenCalledTimes(2);
});

describe("a save that ends while the chatbox draws the card in another conversation", () => {
  /** The chatbox's memory of one card, as `DashboardAssistantWorkspace` keeps it across the card's remounts. */
  function chatboxMemory() {
    let kept: unknown;
    const listeners = new Set<() => void>();
    return {
      read: () => kept,
      write: (value: unknown) => { kept = value; },
      settle: (patch: object) => { kept = { ...(kept as object), ...patch }; listeners.forEach((listener) => listener()); },
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
  }
  const oneLine = { ...workflow, draft: { ...workflow.draft, lines: [workflow.draft.lines[0]] } };

  async function drawCard(memory: ReturnType<typeof chatboxMemory>) {
    mocks.load.mockResolvedValue({ ok: true, data: { projectName: "Affaire fictive", technicians: [martin] } });
    const view = render(<SWRConfig value={{ provider: () => new Map() }}>
      <AssistantMaterialDraft owner={owner} workflow={oneLine} onClose={vi.fn()} memory={memory} />
    </SWRConfig>);
    await screen.findByText(/^Affaire « Affaire fictive »$/);
    return view;
  }

  async function startSave(answer: Promise<unknown>) {
    const user = userEvent.setup();
    const memory = chatboxMemory();
    mocks.save.mockReturnValueOnce(answer);
    const first = await drawCard(memory);
    await screen.findByRole("option", { name: "L. Martin" });
    await user.click(saveButton());
    const id = mocks.save.mock.calls[0][1].id as string;
    first.unmount();
    // Drawn in the other conversation while the save is under way: the same confirmation, the same identifier.
    const second = await drawCard(memory);
    expect(screen.getByRole("button", { name: "Retrouver la demande" })).toBeVisible();
    return { user, memory, id, second };
  }

  it("shows the request saved in every conversation it is drawn in, and never sends it again", async () => {
    let answer: (value: unknown) => void = () => {};
    const { user, memory, id, second } = await startSave(new Promise((resolve) => { answer = resolve; }));
    answer({ ok: true, data: id });
    expect(await screen.findByRole("link", { name: "Ouvrir la demande" })).toHaveAttribute("href", expect.stringMatching(new RegExp(`/${id}$`)));
    second.unmount();

    await drawCard(memory);
    expect(screen.getByRole("link", { name: "Ouvrir la demande" })).toHaveAttribute("href", expect.stringMatching(new RegExp(`/${id}$`)));
    expect(screen.queryByRole("button", { name: /Enregistrer le brouillon|Réessayer l’enregistrement/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Fermer" }));
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(receiptKey)).toBeNull();
  });

  it("resends a save whose answer was lost under the same identifier, however many times the card is drawn again", async () => {
    let answer: (value: unknown) => void = () => {};
    const { user, memory, id, second } = await startSave(new Promise((resolve) => { answer = resolve; }));
    answer({ ok: false, unconfirmed: true, message: "Enregistrement non confirmé." });
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Enregistrement non confirmé."));
    second.unmount();

    await drawCard(memory);
    mocks.save.mockImplementationOnce(async (_owner, form: { id: string }) => ({ ok: true, data: form.id }));
    await user.click(screen.getByRole("button", { name: "Réessayer l’enregistrement" }));
    expect(mocks.save.mock.calls.map(([, form]) => form.id)).toEqual([id, id]);
    expect(await screen.findByRole("link", { name: "Ouvrir la demande" })).toBeVisible();
  });
});

it("does not submit a draft without a kept confirmation ID", async () => {
  const user = userEvent.setup();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Unavailable", "QuotaExceededError"); });
  openDraft({ ...workflow, draft: { ...workflow.draft, lines: [workflow.draft.lines[0]] } });
  await screen.findByRole("option", { name: "L. Martin" });
  await user.click(saveButton());
  expect(screen.getByRole("alert")).toHaveTextContent("Le stockage de session est indisponible");
  expect(mocks.save).not.toHaveBeenCalled();
});

it("restores the confirmed lines after an interrupted save and resends them under the same ID", async () => {
  const user = userEvent.setup();
  mocks.save.mockResolvedValueOnce({ ok: false, unconfirmed: true, message: "Enregistrement non confirmé." });
  const first = openDraft();
  await screen.findByRole("option", { name: "L. Martin" });
  await correctSecondLine(user);
  await user.click(saveButton());
  expect(await screen.findByRole("button", { name: "Retrouver la demande" })).toBeVisible();
  const confirmed = mocks.save.mock.calls[0][1];
  expect(JSON.parse(sessionStorage.getItem(receiptKey) ?? "null")).toEqual(confirmed);
  first.unmount();

  // A new dictation on the same affaire reopens the confirmed request, not the new words.
  mocks.save.mockImplementationOnce(async (_owner, form: { id: string }) => ({ ok: true, data: form.id }));
  openDraft({ ...workflow, draft: { ...workflow.draft, lines: [{ ...workflow.draft.lines[0], productType: "Manchon" }] } });
  await screen.findByRole("option", { name: "L. Martin" });
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Coude cuivre42" + "12u", "Vanne à sphèreDN 50" + "8u", "Tube cuivre42×1,5" + "30m",
  ]);
  expect(screen.getByRole("combobox", { name: "Technicien" })).toBeDisabled();
  await user.click(saveButton());
  expect(mocks.save).toHaveBeenNthCalledWith(2, owner, confirmed);
  expect(await screen.findByRole("link", { name: "Ouvrir la demande" })).toBeVisible();
});

it("finds a request saved before the interruption without sending it again", async () => {
  const user = userEvent.setup();
  const attempt = {
    id: crypto.randomUUID(), projectId, technicianId: null, neededOn: null, urgent: false,
    lines: [{ productType: "Coude cuivre", quantity: 12, unit: "u", dimension: "42" }],
  };
  sessionStorage.setItem(receiptKey, JSON.stringify(attempt));
  const lookup = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ data: { request: { id: attempt.id } } }));
  openDraft();
  await user.click(await screen.findByRole("button", { name: "Retrouver la demande" }));
  expect(lookup).toHaveBeenCalledExactlyOnceWith(`/api/affaires/${projectId}/material-requests/${attempt.id}`, { cache: "no-store" });
  expect(await screen.findByRole("link", { name: "Ouvrir la demande" })).toHaveAttribute("href", expect.stringMatching(new RegExp(`/${attempt.id}$`)));
  expect(mocks.save).not.toHaveBeenCalled();
});

it("shows a conflict in words and keeps the confirmation to find the request", async () => {
  const user = userEvent.setup();
  const attempt = {
    id: crypto.randomUUID(), projectId, technicianId: martin.id, neededOn: null, urgent: true,
    lines: [{ productType: "Coude cuivre", quantity: 12, unit: "u", dimension: "42" }],
  };
  sessionStorage.setItem(receiptKey, JSON.stringify(attempt));
  mocks.save.mockResolvedValueOnce({ ok: false, message: "Cette demande a déjà été enregistrée ou modifiée. Retrouvez-la avant de recommencer." });
  openDraft();
  await screen.findByRole("option", { name: "L. Martin" });
  await user.click(saveButton());
  expect(screen.getByRole("alert")).toHaveTextContent("Cette demande a déjà été enregistrée ou modifiée.");
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith(owner, attempt);
  expect(screen.getByRole("button", { name: "Retrouver la demande" })).toBeEnabled();
  expect(JSON.parse(sessionStorage.getItem(receiptKey) ?? "null")).toEqual(attempt);
});
