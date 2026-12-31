import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: function MockLink({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) {
    return <a href={href}>{children}</a>;
  },
}));

vi.mock("@/lib/estimates/version-creation-client", () => ({
  createEstimate: vi.fn().mockResolvedValue("version-abc-123"),
}));
vi.mock("@/lib/estimates/templates-client", () => ({
  fetchEstimateTemplates: vi.fn().mockResolvedValue([]),
  instantiateEstimateFromTemplate: vi
    .fn()
    .mockResolvedValue({ versionId: "version-tpl-123" }),
}));
vi.mock("@/lib/estimates/linked-dpgf-client", () => ({
  fetchAffaireLinkedDpgfSource: vi.fn().mockResolvedValue(null),
  importLinkedDpgfSource: vi.fn().mockResolvedValue({
    sourceImportId: "11111111-1111-4111-8111-111111111111",
    targetVersionId: "version-tpl-123",
    createdSectionId: "33333333-3333-4333-8333-333333333333",
    createdLineIds: [],
    importedLinesCount: 0,
    skippedLinesCount: 0,
    totals: {
      totalHtCents: 0,
      totalTaxCents: 0,
      totalTtcCents: 0,
    },
    versionToken: null,
  }),
}));

vi.mock("@/lib/estimates/margin-tiers", () => ({
  getMarginTiers: vi.fn().mockReturnValue([
    { id: "t1", threshold_cents: 0, multiplier: 1.6, position: 0 },
    { id: "t2", threshold_cents: 10_000_000, multiplier: 1.45, position: 1 },
  ]),
}));

vi.mock("@/lib/money", () => ({
  SUPPORTED_ESTIMATE_CURRENCIES: ["EUR", "USD", "GBP"],
  formatEUR: (cents: number) => `${(cents / 100).toFixed(2)} EUR`,
  formatCurrency: (cents: number, currency: string) => `${(cents / 100).toFixed(2)} ${currency}`,
}));

// Lazy-import after mocks are wired
import { EstimateCreationWizard } from "@/components/estimates/EstimateCreationWizard";
import { UserProvider } from "@/lib/auth/user-context";
import { EstimateApiError } from "@/lib/estimates/client-errors";
import { createEstimate } from "@/lib/estimates/version-creation-client";
import {
  fetchAffaireLinkedDpgfSource,
  importLinkedDpgfSource,
} from "@/lib/estimates/linked-dpgf-client";
import {
  fetchEstimateTemplates,
  instantiateEstimateFromTemplate,
} from "@/lib/estimates/templates-client";

function wizard(onCreated: () => void, projectId?: string, member = "member", company = "company") {
  return (
    <UserProvider initialUserEmail={`${member}@example.test`} initialProfile={{
      id: member, full_name: "Membre", phone: null, job_title: null, work_email: null, role: "buyer",
      tenant_id: company, tenant_role: "engineer", ui_mode: "expert",
    }}>
      <EstimateCreationWizard onCreated={onCreated} projectId={projectId} />
    </UserProvider>
  );
}

function setup(
  onCreated = vi.fn(),
  options: { projectId?: string } = {}
) {
  const user = userEvent.setup();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const result = render(
    wizard(onCreated, options.projectId),
    {
      container,
    }
  );
  return { user, onCreated, ...result };
}

describe("EstimateCreationWizard", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
  });

  it("restores only this tab's draft after another tab creates an estimate", async () => {
    const first = setup();
    await first.user.type(screen.getByLabelText(/Nom du projet/), "École");
    first.unmount();

    // A fresh tab has separate session storage but shares local storage.
    const firstTab = Object.entries(sessionStorage);
    sessionStorage.clear();
    const second = setup();
    expect(screen.getByLabelText(/Nom du projet/)).toHaveValue("");
    await second.user.type(screen.getByLabelText(/Nom du projet/), "Gare");
    await second.user.click(screen.getByRole("button", { name: /Créer directement/ }));
    await waitFor(() => expect(second.onCreated).toHaveBeenCalledOnce());
    second.unmount();
    const reopened = setup();
    expect(screen.getByLabelText(/Nom du projet/)).toHaveValue("");
    reopened.unmount();

    sessionStorage.clear();
    for (const [key, value] of firstTab) sessionStorage.setItem(key, value);
    await act(async () => { setup(); });
    expect(screen.getByLabelText(/Nom du projet/)).toHaveValue("École");
  });

  it("separates drafts when switching project, user or company in the same tab", async () => {
    const { user, rerender, onCreated } = setup(vi.fn(), { projectId: "a" });
    const title = () => screen.getByLabelText("Titre de la version");
    await user.type(title(), "Plomberie");
    for (const other of [wizard(onCreated, "b"), wizard(onCreated, "a", "other"), wizard(onCreated, "a", "member", "other")]) {
      rerender(other);
      expect(title()).toHaveValue("");
      await act(async () => rerender(wizard(onCreated, "a")));
      expect(title()).toHaveValue("Plomberie");
    }
  });

  it("defaults the estimate date to the Paris day across midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-30T22:01:00Z") });
    try {
      const { user } = setup();
      await user.type(screen.getByLabelText(/Nom du projet/), "Étude");
      await user.click(screen.getByRole("button", { name: /Suivant/ }));
      expect(screen.getByLabelText(/Date devis/)).toHaveValue("2026-07-01");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps quick create disabled after success to prevent duplicate creation", async () => {
    const { user, onCreated } = setup();

    await user.type(screen.getByLabelText(/Nom du projet/), "Quick create");

    const quickCreateButton = screen.getByRole("button", {
      name: /Créer directement/,
    });
    await user.click(quickCreateButton);

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith("version-abc-123");
    });
    expect(quickCreateButton).toBeDisabled();

    await user.click(quickCreateButton);
    expect(vi.mocked(createEstimate)).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("a late receipt after Back clears only the submitted draft (new edits: %s)", async (edited) => {
    const receipt = Promise.withResolvers<string>();
    vi.mocked(createEstimate).mockReturnValueOnce(receipt.promise);
    const first = setup();
    const name = () => screen.getByLabelText(/Nom du projet/);
    await first.user.type(name(), "Gare");
    await first.user.click(screen.getByRole("button", { name: /Créer directement/ }));
    expect(name()).toBeDisabled();
    first.unmount();
    if (edited) {
      const newer = setup();
      await newer.user.type(name(), " Nord");
      newer.unmount();
    }
    await act(async () => receipt.resolve("version-abc-123"));
    expect(first.onCreated).not.toHaveBeenCalled();
    await act(async () => { setup(); });
    expect(name()).toHaveValue(edited ? "Gare Nord" : "");
    expect(screen.queryByText(/vérifiez avant de recommencer/)).toBeNull();
  });

  it("does not let an older receipt clear a newer submission in the same tab", async () => {
    const receipt = Promise.withResolvers<string>();
    vi.mocked(createEstimate).mockReturnValueOnce(receipt.promise).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const first = setup();
    const create = () => screen.getByRole("button", { name: /Créer directement/ });
    await first.user.type(screen.getByLabelText(/Nom du projet/), "Gare");
    await first.user.click(create());
    first.unmount();
    const second = setup();
    await second.user.click(create());
    second.unmount();
    await act(async () => receipt.resolve("version-abc-123"));
    await act(async () => { setup(); });
    expect(screen.getByLabelText(/Nom du projet/)).toHaveValue("Gare");
    expect(screen.getByRole("alert")).toHaveTextContent(/vérifiez avant de recommencer/);
    expect(createEstimate).toHaveBeenCalledTimes(2);
  });

  it("warns before retry when the server's receipt is incomplete", async () => {
    vi.mocked(createEstimate).mockRejectedValueOnce(Object.assign(new Error("Impossible de créer le chiffrage."), {
      code: "BATCH_OUTCOME_UNKNOWN",
    }));
    const { user } = setup();
    await user.type(screen.getByLabelText(/Nom du projet/), "Gare");
    await user.click(screen.getByRole("button", { name: /Créer directement/ }));
    expect(screen.getByRole("alert")).toHaveTextContent(/vérifiez avant de recommencer/);
  });

  it.each([408, 500, 504, "offline"] as const)("keeps the warning across an edit and reload after %s", async (failure) => {
    vi.mocked(createEstimate).mockRejectedValueOnce(failure === "offline"
      ? new TypeError("Failed to fetch")
      : new EstimateApiError("Réponse indisponible.", failure, undefined, null));
    const first = setup();
    const name = () => screen.getByLabelText(/Nom du projet/);
    await first.user.type(name(), "Gare");
    await first.user.click(screen.getByRole("button", { name: /Créer directement/ }));
    expect(screen.getByRole("alert")).toHaveTextContent(/vérifiez avant de recommencer/);
    await first.user.type(name(), " Nord");
    first.unmount();
    await act(async () => { setup(); });
    expect(name()).toHaveValue("Gare Nord");
    expect(screen.getByRole("alert")).toHaveTextContent(/vérifiez avant de recommencer/);
    expect(createEstimate).toHaveBeenCalledOnce();
  });

  it("warns when Back or a reload interrupted the previous submission before a receipt arrived", async () => {
    const receipt = Promise.withResolvers<string>();
    vi.mocked(createEstimate).mockReturnValueOnce(receipt.promise);
    const first = setup();
    await first.user.type(screen.getByLabelText(/Nom du projet/), "Gare");
    await first.user.click(screen.getByRole("button", { name: /Créer directement/ }));
    first.unmount();
    await act(async () => { setup(); });
    expect(screen.getByLabelText(/Nom du projet/)).toHaveValue("Gare");
    expect(screen.getByRole("alert")).toHaveTextContent(/vérifiez avant de recommencer/);
    expect(createEstimate).toHaveBeenCalledOnce();
    await act(async () => receipt.resolve("version-abc-123"));
  });

  it("rejects an oversized pasted name before quick creation and accepts a correction", async () => {
    const { user } = setup();
    const name = screen.getByLabelText(/Nom du projet/);
    await user.click(name);
    await user.paste("Le passage du train. ".repeat(5000));
    const create = screen.getByRole("button", { name: /Créer directement/ });
    await user.click(create);
    expect(createEstimate).not.toHaveBeenCalled();
    expect(name).toHaveAccessibleDescription("Texte trop long.");
    await user.clear(name);
    await user.paste("École");
    await user.click(create);
    expect(createEstimate).toHaveBeenCalledWith(expect.objectContaining({ projectName: "École" }));
  });

  it("allows retry after a lost connection but never resubmits a confirmed estimate during navigation", async () => {
    vi.mocked(createEstimate).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { user, onCreated } = setup();
    await user.type(screen.getByLabelText(/Nom du projet/), "Gare");
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    const create = screen.getByRole("button", { name: /Créer le chiffrage/ });
    await user.click(create);
    expect(await screen.findByText(/vérifiez avant de recommencer/)).toBeVisible();
    expect(create).toBeEnabled();
    await user.click(create);
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("version-abc-123"));
    await user.click(create);
    expect(createEstimate).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("link", { name: "Ouvrir le chiffrage" })).toHaveAttribute("href", "/dashboard/estimates/version-abc-123/edit");
  });

  it("keeps decimal typing stable in numeric step-2 fields", async () => {
    const { user } = setup();

    await user.type(screen.getByLabelText(/Nom du projet/), "Project Numbers");
    await user.click(screen.getByRole("button", { name: /Suivant/ }));

    const coefficientInput = screen.getByLabelText("Coefficient de vente FO");
    await user.clear(coefficientInput);
    await user.type(coefficientInput, "1,25");
    expect(coefficientInput).toHaveValue("1,25");

    const taxInput = screen.getByLabelText(/TVA \(%\)/);
    await user.clear(taxInput);
    await user.type(taxInput, "5.5");
    expect((taxInput as HTMLInputElement).value).toBe("5.5");
  });

  it("recalls the sale coefficients just entered before creating", async () => {
    const { user } = setup();
    await user.type(screen.getByLabelText(/Nom du projet/), "Étude");
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    const coefficient = screen.getByLabelText("Coefficient de vente FO");
    await user.clear(coefficient);
    await user.type(coefficient, "1,45");
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    const recap = within(screen.getByRole("region", { name: "Récapitulatif" }));
    expect(recap.getByText(/FO 1,45 - MO 1,2/)).toBeVisible();
    expect(recap.queryByText("Marge")).toBeNull();
  });

  it("goes back to a step already done from the trail, and no further than the work", async () => {
    const { user } = setup();
    const trail = () => screen.getByRole("list", { name: "Étapes de création" });

    expect(within(trail()).queryByRole("button")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/Nom du projet/), "Étude");
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    expect(within(trail()).getAllByRole("button")).toHaveLength(1);

    await user.click(within(trail()).getByRole("button", { name: "Projet" }));
    expect(screen.getByLabelText(/Nom du projet/)).toHaveValue("Étude");
  });

  it("keeps a selected template across an offline reload without submitting a blank estimate", async () => {
    const template = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Modèle du port",
      description: null, sourceVersionId: null, createdBy: null, itemCount: 2,
      createdAt: "2026-03-05T09:00:00.000Z", updatedAt: "2026-03-05T09:00:00.000Z",
    };
    vi.mocked(fetchEstimateTemplates)
      .mockResolvedValueOnce([template])
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce([template]);
    const first = setup();
    const next = () => first.user.click(screen.getByRole("button", { name: /Suivant/ }));
    await first.user.type(screen.getByLabelText(/Nom du projet/), "Port");
    await next();
    await next();
    await first.user.click(screen.getByRole("button", { name: /Depuis un modèle/ }));
    await first.user.selectOptions(screen.getByLabelText(/Modèle \(10 plus récents\)/), template.id);
    first.unmount();

    const offline = setup();
    await next();
    await next();
    expect(screen.getByRole("button", { name: /Créer le chiffrage/ })).toBeDisabled();
    expect(screen.getByText(/Connexion interrompue/)).toBeVisible();
    expect(screen.queryByText("Aucun modèle disponible.")).not.toBeInTheDocument();
    await offline.user.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByLabelText(/Modèle \(10 plus récents\)/)).toHaveValue(template.id);
    await offline.user.click(screen.getByRole("button", { name: /Créer le chiffrage/ }));
    expect(instantiateEstimateFromTemplate).toHaveBeenCalledWith(template.id, expect.anything());
    expect(createEstimate).not.toHaveBeenCalled();
  });

  it("requires a new choice when the saved template is no longer listed", async () => {
    sessionStorage.setItem("est-wizard-draft:company:member:new", JSON.stringify({
      projectName: "Atelier", creationMode: "template", selectedTemplateId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    }));
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    const create = screen.getByRole("button", { name: /Créer le chiffrage/ });
    expect(create).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Nouveau (vide)" }));
    expect(create).toBeEnabled();
  });

  it("falls back to blank creation and disables template mode when list is empty", async () => {
    sessionStorage.setItem(
      "est-wizard-draft:company:member:new",
      JSON.stringify({
        projectName: "Flow sans template",
        creationMode: "template",
      }),
    );

    const { user } = setup();

    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    await user.click(screen.getByRole("button", { name: /Suivant/ }));

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Depuis un modèle/ }),
      ).toBeDisabled();
    });
    expect(
      screen.getByText("Aucun modèle disponible."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Créer le chiffrage/ }));

    await waitFor(() => {
      expect(vi.mocked(createEstimate)).toHaveBeenCalled();
    });
    expect(
      screen.queryByText("Veuillez sélectionner un template."),
    ).not.toBeInTheDocument();
  });

  it("injects project family note into createEstimate payload", async () => {
    const { user, onCreated } = setup();

    await user.type(screen.getByLabelText(/Nom du projet/), "Flow payload");
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    await user.selectOptions(screen.getByLabelText(/Famille de projet/), "Maintenance");
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    await user.click(screen.getByRole("button", { name: /Créer le chiffrage/ }));

    await waitFor(() => {
      expect(vi.mocked(createEstimate)).toHaveBeenCalledWith(
        expect.objectContaining({
          projectNotes: "Famille Achat: Maintenance",
        }),
      );
      expect(onCreated).toHaveBeenCalledWith("version-abc-123");
    });
  });

  it("requires an explicit opt-out when the automatic DPGF check fails", async () => {
    vi.mocked(fetchAffaireLinkedDpgfSource).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { user } = setup(vi.fn(), { projectId: "22222222-2222-4222-8222-222222222222" });
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    const create = screen.getByRole("button", { name: /Créer le chiffrage/ });
    expect(create).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Démarrer sans DPGF" }));
    expect(create).toBeEnabled();
  });

  it("preserves an explicit choice to skip the linked DPGF across reload", async () => {
    const projectId = "22222222-2222-4222-8222-222222222222";
    const source = {
      importId: "11111111-1111-4111-8111-111111111111", filename: "Prix.xlsx",
      sourceFormat: "xlsx", importStatus: "completed", mappingStatus: "mapped", parseMode: "strict",
      importedAt: "2026-03-05T08:00:00.000Z", mappingUpdatedAt: "2026-03-05T08:15:00.000Z",
      rowCount: 2, mappedRowCount: 2,
    } as const;
    vi.mocked(fetchAffaireLinkedDpgfSource).mockResolvedValueOnce(source).mockResolvedValueOnce(source);
    async function openImport() {
      const view = setup(vi.fn(), { projectId });
      await view.user.click(screen.getByRole("button", { name: /Suivant/ }));
      await view.user.click(screen.getByRole("button", { name: /Suivant/ }));
      await screen.findByText(/Prix.xlsx/);
      return view;
    }
    const first = await openImport();
    expect(screen.getByRole("button", { name: "DPGF source à importer" })).toHaveAttribute("aria-pressed", "true");
    await first.user.click(screen.getByRole("button", { name: "Démarrer sans DPGF" }));
    first.unmount();
    const second = await openImport();
    expect(screen.getByRole("button", { name: "Démarrer sans DPGF" })).toHaveAttribute("aria-pressed", "true");
    await second.user.click(screen.getByRole("button", { name: /Créer le chiffrage/ }));
    expect(vi.mocked(createEstimate).mock.calls[0][0].creationMode).toBeUndefined();
  });

  it("continues to created version when linked DPGF import fails after template creation", async () => {
    vi.mocked(fetchEstimateTemplates).mockResolvedValueOnce([
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        name: "Template A",
        description: null,
        sourceVersionId: null,
        createdBy: null,
        createdAt: "2026-03-05T09:00:00.000Z",
        updatedAt: "2026-03-05T09:00:00.000Z",
        itemCount: 4,
      },
    ]);
    vi.mocked(fetchAffaireLinkedDpgfSource).mockResolvedValueOnce({
      importId: "11111111-1111-4111-8111-111111111111",
      filename: "HEX-DPGF.xlsx",
      sourceFormat: "xlsx",
      importStatus: "completed",
      mappingStatus: "mapped",
      importedAt: "2026-03-05T08:00:00.000Z",
      mappingUpdatedAt: "2026-03-05T08:15:00.000Z",
      parseMode: "strict",
      rowCount: 171,
      mappedRowCount: 171,
    });
    vi.mocked(importLinkedDpgfSource).mockRejectedValueOnce(
      new Error("Import temporairement indisponible."),
    );

    const { user, onCreated } = setup(vi.fn(), {
      projectId: "22222222-2222-4222-8222-222222222222",
    });

    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    await user.click(screen.getByRole("button", { name: /Suivant/ }));
    await waitFor(() => {
      expect(
        screen.getByText(/Source détectée : HEX-DPGF.xlsx/),
      ).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Depuis un modèle/ }));
    await user.selectOptions(
      screen.getByLabelText(/Modèle \(10 plus récents\)/),
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );
    await user.click(screen.getByRole("button", { name: /Créer le chiffrage/ }));

    await waitFor(() => {
      expect(vi.mocked(instantiateEstimateFromTemplate)).toHaveBeenCalledWith(
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        expect.objectContaining({
          projectId: "22222222-2222-4222-8222-222222222222",
        }),
      );
      expect(vi.mocked(importLinkedDpgfSource)).toHaveBeenCalledWith("version-tpl-123");
      expect(onCreated).toHaveBeenCalledWith("version-tpl-123", {
        linkedDpgfImportWarning:
          "Le chiffrage a été créé, mais le DPGF source n'a pas pu être importé : Import temporairement indisponible.",
      });
    });
  });
});
