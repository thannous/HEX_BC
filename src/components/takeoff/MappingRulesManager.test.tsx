import { cleanup,render,screen,waitFor,within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

import { MappingRulesManager } from "@/components/takeoff/MappingRulesManager";
import { fetchEstimateAssemblies } from "@/lib/estimates/assemblies-client";
import {
createTakeoffMappingRule,
deleteTakeoffMappingRule,
fetchTakeoffMappingRules,
updateTakeoffMappingRule,
} from "@/lib/takeoff/client";
import type {
CreateTakeoffMappingRuleInput,
TakeoffMappingRule,
UpdateTakeoffMappingRuleInput,
} from "@/lib/takeoff/types";

vi.mock("@/lib/takeoff/client", () => {
  return {
    isTakeoffApiError: () => false,
    fetchTakeoffMappingRules: vi.fn(),
    createTakeoffMappingRule: vi.fn(),
    updateTakeoffMappingRule: vi.fn(),
    deleteTakeoffMappingRule: vi.fn(),
  };
});

vi.mock("@/lib/estimates/assemblies-client", () => {
  return {
    fetchEstimateAssemblies: vi.fn(),
  };
});

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const RULE_A_ID = "22222222-2222-4222-8222-222222222222";
const RULE_B_ID = "33333333-3333-4333-8333-333333333333";
const CREATED_RULE_ID = "44444444-4444-4444-8444-444444444444";
const ASSEMBLY_ID = "55555555-5555-4555-8555-555555555555";

let rulesState: TakeoffMappingRule[] = [];

function makeRule(
  input: Partial<TakeoffMappingRule> &
    Pick<TakeoffMappingRule, "id" | "name" | "match_pattern" | "action" | "action_params">
): TakeoffMappingRule {
  return {
    id: input.id,
    tenant_id: input.tenant_id ?? TENANT_ID,
    created_at: input.created_at ?? "2026-02-25T12:00:00.000Z",
    updated_at: input.updated_at ?? "2026-02-25T12:00:00.000Z",
    created_by: input.created_by ?? null,
    name: input.name,
    match_pattern: input.match_pattern,
    match_type: input.match_type ?? "contains",
    priority: input.priority ?? 10,
    is_active: input.is_active ?? true,
    action: input.action,
    action_params: input.action_params,
  } as TakeoffMappingRule;
}

function applyUpdate(
  current: TakeoffMappingRule,
  patch: UpdateTakeoffMappingRuleInput
): TakeoffMappingRule {
  if ("action" in patch) {
    return {
      ...current,
      ...patch,
      updated_at: "2026-02-25T12:30:00.000Z",
    } as TakeoffMappingRule;
  }

  return {
    ...current,
    ...patch,
    updated_at: "2026-02-25T12:30:00.000Z",
  };
}

function createRuleFromInput(input: CreateTakeoffMappingRuleInput): TakeoffMappingRule {
  return {
    id: CREATED_RULE_ID,
    tenant_id: TENANT_ID,
    created_at: "2026-02-25T12:15:00.000Z",
    updated_at: "2026-02-25T12:15:00.000Z",
    created_by: null,
    name: input.name,
    match_pattern: input.match_pattern,
    match_type: input.match_type,
    priority: input.priority ?? 100,
    is_active: input.is_active ?? true,
    action: input.action,
    action_params: input.action_params,
  } as TakeoffMappingRule;
}

function renderManager() {
  return render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        dedupingInterval: 0,
        focusThrottleInterval: 0,
      }}
    >
      <MappingRulesManager />
    </SWRConfig>
  );
}

describe("MappingRulesManager", () => {
  beforeEach(() => {
    rulesState = [
      makeRule({
        id: RULE_A_ID,
        name: "Renommer PVC",
        match_pattern: "pvc",
        priority: 10,
        action: "rename",
        action_params: {
          designation: "Tube PVC pression",
        },
      }),
      makeRule({
        id: RULE_B_ID,
        name: "Ignorer lot test",
        match_pattern: "lot test",
        priority: 20,
        action: "skip",
        action_params: {},
      }),
    ];

    vi.mocked(fetchTakeoffMappingRules).mockImplementation(
      async () => [...rulesState]
    );
    vi.mocked(fetchEstimateAssemblies).mockResolvedValue([
      {
        id: ASSEMBLY_ID,
        name: "Cloison BA13",
        description: null,
        createdBy: null,
        createdAt: "2026-02-25T12:00:00.000Z",
        updatedAt: "2026-02-25T12:00:00.000Z",
        itemCount: 3,
      },
    ]);
    vi.mocked(createTakeoffMappingRule).mockImplementation(async (input) => {
      const created = createRuleFromInput(input as CreateTakeoffMappingRuleInput);
      rulesState = [...rulesState, created];
      return created;
    });
    vi.mocked(updateTakeoffMappingRule).mockImplementation(async (ruleId, patch) => {
      const existing = rulesState.find((rule) => rule.id === ruleId);
      if (!existing) {
        throw new Error("Rule not found");
      }

      const updated = applyUpdate(existing, patch as UpdateTakeoffMappingRuleInput);
      rulesState = rulesState.map((rule) => (rule.id === ruleId ? updated : rule));
      return updated;
    });
    vi.mocked(deleteTakeoffMappingRule).mockImplementation(async (ruleId) => {
      rulesState = rulesState.filter((rule) => rule.id !== ruleId);
      return {
        deleted: true,
        rule_id: ruleId,
      };
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("does not rollback applied priorities when refresh fails after successful writes", async () => {
    const user = userEvent.setup();
    let fetchCallCount = 0;
    vi.mocked(fetchTakeoffMappingRules).mockImplementation(async () => {
      fetchCallCount += 1;
      if (fetchCallCount >= 2) {
        throw new Error("Refresh failed");
      }
      return [...rulesState];
    });

    renderManager();

    const priorityInput = await screen.findByLabelText("Priorité de Renommer PVC");
    await user.clear(priorityInput);
    await user.type(priorityInput, "35");
    await user.click(screen.getByRole("button", { name: "Enregistrer l’ordre" }));

    await waitFor(() => {
      expect(
        vi
          .mocked(updateTakeoffMappingRule)
          .mock.calls.some(
            (call) => call[0] === RULE_A_ID && (call[1] as { priority?: number }).priority === 35
          )
      ).toBe(true);
    });

    const ruleAPriorityCalls = vi
      .mocked(updateTakeoffMappingRule)
      .mock.calls.filter(
        (call) => call[0] === RULE_A_ID && typeof (call[1] as { priority?: number }).priority === "number"
      )
      .map((call) => (call[1] as { priority?: number }).priority);

    expect(ruleAPriorityCalls).toEqual([35]);
    expect(
      await screen.findByText(/Ordre des priorités enregistré/)
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Impossible de sauvegarder l'ordre des priorités.")
    ).not.toBeInTheDocument();
  });

  it("says a refused save in the dialog, beside its confirmation, and keeps the rule typed", async () => {
    const user = userEvent.setup();
    vi.mocked(updateTakeoffMappingRule).mockRejectedValueOnce(new Error("Pattern déjà utilisé par une autre règle."));
    renderManager();

    await user.click(await screen.findByRole("button", { name: "Modifier Renommer PVC" }));
    const dialog = await screen.findByRole("dialog", { name: "Modifier la règle de mapping" });
    await user.type(within(dialog).getByLabelText("Nom de la règle"), " bis");
    await user.click(within(dialog).getByRole("button", { name: "Enregistrer la règle" }));

    const refusal = await within(dialog).findByRole("alert");
    expect(refusal).toHaveTextContent("Pattern déjà utilisé par une autre règle.");
    // Beside the action: in the same row as the confirmation that was pressed.
    const confirmation = within(dialog).getByRole("button", { name: "Enregistrer la règle" });
    expect(refusal.parentElement?.parentElement).toContainElement(confirmation);
    expect(within(dialog).getByLabelText("Nom de la règle")).toHaveValue("Renommer PVC bis");
  });

  it("asks before Escape throws a typed rule away, and lets an untouched editor close", async () => {
    const user = userEvent.setup();
    renderManager();

    await user.click(await screen.findByRole("button", { name: "Modifier Renommer PVC" }));
    await screen.findByRole("dialog", { name: "Modifier la règle de mapping" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Modifier Renommer PVC" }));
    const dialog = await screen.findByRole("dialog", { name: "Modifier la règle de mapping" });
    const name = within(dialog).getByLabelText("Nom de la règle");
    await user.type(name, " bis");
    await user.keyboard("{Escape}");

    const question = await within(dialog).findByRole("alert");
    expect(question).toHaveTextContent("Abandonner la règle en cours ?");
    expect(screen.getByRole("dialog", { name: "Modifier la règle de mapping" })).toBeInTheDocument();
    await user.click(within(question).getByRole("button", { name: "Continuer la saisie" }));
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(name).toHaveFocus();
    expect(name).toHaveValue("Renommer PVC bis");

    await user.keyboard("{Escape}");
    await user.click(await within(dialog).findByRole("button", { name: "Abandonner" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(updateTakeoffMappingRule).not.toHaveBeenCalled();
  });

  // The second review: Escape, Escape again, then « Continuer la saisie » left the focus on the page.
  it("brings the focus back to the field typed in after a second Escape on the question", async () => {
    const user = userEvent.setup();
    renderManager();
    await user.click(await screen.findByRole("button", { name: "Modifier Renommer PVC" }));
    const dialog = await screen.findByRole("dialog", { name: "Modifier la règle de mapping" });
    const name = within(dialog).getByLabelText("Nom de la règle");
    await user.type(name, " ter");
    await user.keyboard("{Escape}");
    const question = await within(dialog).findByRole("alert");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Modifier la règle de mapping" })).toBeInTheDocument();
    await user.click(within(question).getByRole("button", { name: "Continuer la saisie" }));
    expect(name).toHaveFocus();
    expect(name).toHaveValue("Renommer PVC ter");
  });

  it("repeats in the dialog that the works could not be loaded", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchEstimateAssemblies).mockRejectedValue(new Error("Ouvrages indisponibles."));
    renderManager();

    await user.click(await screen.findByRole("button", { name: "Nouvelle règle" }));
    const dialog = await screen.findByRole("dialog", { name: "Nouvelle règle de mapping" });
    expect(await within(dialog).findByText("Ouvrages indisponibles.")).toBeInTheDocument();
  });

  it("reads a rule's pattern and action whole, never only in a tooltip", async () => {
    rulesState = [makeRule({
      id: RULE_A_ID,
      name: "Renommer PVC",
      match_pattern: "tube pvc pression diamètre extérieur 110 mm évacuation eaux usées",
      action: "rename",
      action_params: { designation: "Tube PVC pression diamètre extérieur 110 mm pour évacuation des eaux usées" },
    })];
    renderManager();

    const pattern = await screen.findByText(/tube pvc pression diamètre extérieur 110 mm évacuation eaux usées/);
    const action = screen.getByText(/Tube PVC pression diamètre extérieur 110 mm pour évacuation des eaux usées/);
    expect(pattern.closest("[title]")).toBeNull();
    expect(action.closest("[title]")).toBeNull();
  });

  it("offers one « Nouvelle règle » when there is no rule yet", async () => {
    rulesState = [];
    renderManager();

    expect(await screen.findByText("Aucune règle de mapping.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Nouvelle règle" })).toHaveLength(1);
  });
});
