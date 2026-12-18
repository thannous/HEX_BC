import "@testing-library/jest-dom/vitest";

import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { ExclusionsProposalContext } from "./editor/proposal-context";
import { useAutoSave } from "@/hooks/useAutoSave";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EstimateSettingsPanel,
} from "@/components/estimates/EstimateSettingsPanel";
import { type EstimateSettingsState } from "@/lib/estimates/editor-settings-state";
import type { ExclusionRecallLine } from "@/lib/estimates/offer-limits-recall";

function ControlledEstimateSettingsPanel({
  initialSettings,
  reservedLineTitles,
  provisionalQuantityMentions,
  exclusionRecallLines,
  isReadOnly = false,
}: Readonly<{
  initialSettings: EstimateSettingsState;
  reservedLineTitles?: readonly string[];
  provisionalQuantityMentions?: readonly string[];
  exclusionRecallLines?: readonly ExclusionRecallLine[];
  isReadOnly?: boolean;
}>) {
  const [settings, setSettings] = useState(initialSettings);

  return (
    <EstimateSettingsPanel
      projectName="Projet test"
      versionNumber={1}
      settings={settings}
      totals={null}
      isSaving={false}
      isReadOnly={isReadOnly}
      error={null}
      onChange={(patch) =>
        setSettings((currentSettings) => ({ ...currentSettings, ...patch }))
      }
      onSave={() => undefined}
      reservedLineTitles={reservedLineTitles}
      provisionalQuantityMentions={provisionalQuantityMentions}
      exclusionRecallLines={exclusionRecallLines}
    />
  );
}

const baseSettings: EstimateSettingsState = {
  title: "Version test",
  exclusions: "",
  date_devis: "2026-03-10",
  validite_jours: 30,
  currency: "EUR",
  margin_multiplier: 1,
  margin_mode: "fixed",
  margin_tiers: [],
  discount_cents: 0,
  discount_mode: "simple",
  discount_steps: [],
  global_coefficient: 1,
  tax_rate_bp: 2000,
  rounding_mode: "none",
  rounding_step_cents: 1,
};

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("EstimateSettingsPanel", () => {
  it("conserve le choix du régime de TVA sans les paragraphes sous le sélecteur", async () => {
    const user = userEvent.setup();
    render(<ControlledEstimateSettingsPanel initialSettings={baseSettings} />);
    const regime = screen.getByRole("combobox", { name: "Régime de TVA" });
    expect(regime).toHaveValue("principal");
    await user.selectOptions(regime, "subcontractor");
    expect(regime).toHaveValue("subcontractor");
    expect(regime).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByText(/À sélectionner uniquement pour une sous-traitance/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Vérifiez le contrat/)).not.toBeInTheDocument();
    await user.selectOptions(regime, "principal");
    expect(regime).toHaveValue("principal");
  });

  it("keeps the preliminary notice independent from editing or clearing exclusions", async () => {
    const user = userEvent.setup();
    render(<ControlledEstimateSettingsPanel initialSettings={{ ...baseSettings, exclusions: "Initial" }} />);
    const notice = screen.getByRole("checkbox", { name: /Préchiffrage sans valeur contractuelle/ });
    const field = screen.getByLabelText("Précisions et exclusions particulières");
    await user.click(notice);
    expect(field).toHaveValue("Initial");
    await user.clear(field);
    await user.type(field, "Peinture exclue");
    expect(notice).toBeChecked();
    await user.click(notice);
    expect(notice).not.toBeChecked();
    expect(field).toHaveValue("Peinture exclue");
  });

  it("keeps typing stable on simple numeric inputs", async () => {
    const user = userEvent.setup();

    render(<ControlledEstimateSettingsPanel initialSettings={baseSettings} />);

    const exclusionsInput = screen.getByLabelText(
      "Précisions et exclusions particulières",
    );
    expect(
      screen.getByText(/limites propres à cette offre/i),
    ).toBeInTheDocument();
    await user.type(exclusionsInput, "Peinture hors perimetre");
    expect((exclusionsInput as HTMLTextAreaElement).value).toBe(
      "Peinture hors perimetre"
    );

    const validityInput = screen.getByLabelText("Validité (jours)");
    await user.clear(validityInput);
    await user.type(validityInput, "45");
    expect((validityInput as HTMLInputElement).value).toBe("45");

    const marginInput = screen.getByLabelText("Marge");
    await user.clear(marginInput);
    await user.type(marginInput, "1.2");
    expect((marginInput as HTMLInputElement).value).toBe("1.2");

    const discountInput = screen.getByLabelText("Remise (EUR HT)");
    await user.clear(discountInput);
    await user.type(discountInput, "12.5");
    expect((discountInput as HTMLInputElement).value).toBe("12.5");

    const taxInput = screen.getByLabelText("TVA unique");
    await user.clear(taxInput);
    await user.type(taxInput, "5.5");
    expect((taxInput as HTMLInputElement).value).toBe("5.5");
  });

  it("keeps historical successive discounts read-only when changing other settings", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <EstimateSettingsPanel
        projectName="Projet test"
        versionNumber={1}
        settings={{
          ...baseSettings,
          discount_mode: "cascade",
          discount_steps: [500],
          global_coefficient: 1.05,
        }}
        totals={null}
        isSaving={false}
        isReadOnly={false}
        error={null}
        onChange={onChange}
        onSave={() => undefined}
      />
    );

    expect(screen.getByText("Remises historiques conservées")).toBeInTheDocument();
    expect(screen.getByText(/Coefficient global : ×1.05/)).toHaveTextContent("Remises : 5 %");
    expect(screen.queryByRole("button", { name: "Cascade" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Coefficient global")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Etape 1 (%)")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Remise (EUR HT)")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Marge par tranche" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ margin_mode: "tiered" });
  });

  // TI-682, lot C, PR 4 (D28): an offer that reserves lines says so in its limits text; the paragraph is inserted after
  // what is already written, and stays editable.
  it("inserts the paragraph listing the reserved lines into the limits text, editable", async () => {
    const user = userEvent.setup();
    render(<ControlledEstimateSettingsPanel initialSettings={{ ...baseSettings, exclusions: "Nettoyage exclu." }}
      reservedLineTitles={["Réseau enterré", "Calorifuge"]} />);
    await user.click(screen.getByRole("button", { name: "Insérer les réserves dans les précisions" }));
    const limits = screen.getByRole("textbox", { name: "Précisions et exclusions particulières" });
    expect(limits).toHaveValue("Nettoyage exclu.\n\nLes prestations suivantes ne sont pas chiffrées dans la présente offre :"
      + "\n- Réseau enterré\n- Calorifuge");
    await user.type(limits, " (à confirmer)");
    expect((limits as HTMLTextAreaElement).value.endsWith("Calorifuge (à confirmer)")).toBe(true);
  });

  // Exclusions (2026-12-10) : la mention reste sur la ligne, et les précisions la rappellent sous « Non compris ».
  it("recalls the PM, NC and HL lines the limits do not cite under « Non compris », once", async () => {
    const user = userEvent.setup();
    render(<ControlledEstimateSettingsPanel initialSettings={{ ...baseSettings, exclusions: "Non compris\n- Compte prorata\n\nCompris\n- Essais" }}
      exclusionRecallLines={[{ id: "a", title: "Réseaux sous dallage", statusLabel: "Pour mémoire" },
        { id: "b", title: "Compte prorata", statusLabel: "Hors lot" }]} />);
    expect(screen.getByText(/1 ligne « Pour mémoire », « Non chiffrée » ou/u)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Rappeler les lignes PM, NC et HL" }));
    expect(screen.getByRole("textbox", { name: "Précisions et exclusions particulières" }))
      .toHaveValue("Non compris\n- Compte prorata\n- Réseaux sous dallage (Pour mémoire)\n\nCompris\n- Essais");
    expect(screen.queryByRole("button", { name: "Rappeler les lignes PM, NC et HL" })).not.toBeInTheDocument();
  });

  it("inserts no recall that would not fit in the limits", async () => {
    const full = "x".repeat(4990);
    render(<ControlledEstimateSettingsPanel initialSettings={{ ...baseSettings, exclusions: full }}
      exclusionRecallLines={[{ id: "a", title: "Réseaux sous dallage", statusLabel: "Pour mémoire" }]} />);
    expect(screen.getByRole("button", { name: "Rappeler les lignes PM, NC et HL" })).toBeDisabled();
    expect(screen.getByTestId("estimate-exclusion-recall-overflow")).toHaveTextContent("Rien n'est inséré");
  });

  it("offers no insertion without a reserved line, nor read-only", () => {
    render(<ControlledEstimateSettingsPanel initialSettings={baseSettings} reservedLineTitles={[]} />);
    expect(screen.queryByRole("button", { name: "Insérer les réserves dans les précisions" })).not.toBeInTheDocument();
    cleanup();
    render(<ControlledEstimateSettingsPanel initialSettings={baseSettings} reservedLineTitles={["Réseau enterré"]} isReadOnly />);
    expect(screen.queryByRole("button", { name: "Insérer les réserves dans les précisions" })).not.toBeInTheDocument();
  });

  // TI-682, lot C, PR 5: the provisional quantity sentences the send asks, appended once each after what is written; when
  // they cannot fit in the limits text (5,000 characters), nothing is inserted and the screen says how many are missing.
  const sentence = (title: string, text = "le plan CVC indice B") =>
    `${title} : quantité provisionnelle de 12 ml, établie sur ${text}, à confirmer selon ${text}.`;
  const INSERT = "Insérer les mentions de quantité provisionnelle";

  it("inserts the provisional quantity sentences still missing from the limits text", async () => {
    const user = userEvent.setup();
    render(<ControlledEstimateSettingsPanel initialSettings={{ ...baseSettings, exclusions: `Néant.\n${sentence("Tube")}` }}
      provisionalQuantityMentions={[sentence("Tube"), sentence("Calorifuge")]} />);
    expect(screen.getByText(/1 mention à écrire/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: INSERT }));
    expect(screen.getByRole("textbox", { name: "Précisions et exclusions particulières" }))
      .toHaveValue(`Néant.\n${sentence("Tube")}\n\n${sentence("Calorifuge")}`);
    expect(screen.queryByRole("button", { name: INSERT })).not.toBeInTheDocument();
  });

  it("inserts nothing when the sentences do not fit, and says how many characters are missing and what unblocks", async () => {
    const user = userEvent.setup();
    const long = "é".repeat(160);
    const mentions = Array.from({ length: 14 }, (_, index) => sentence(`Ligne ${index}`, long));
    const exclusions = "Réseaux enterrés non compris.";
    const missing = `${exclusions}\n\n${mentions.join("\n")}`.length - 5000;
    render(<ControlledEstimateSettingsPanel initialSettings={{ ...baseSettings, exclusions }} provisionalQuantityMentions={mentions} />);
    const button = screen.getByRole("button", { name: INSERT });
    expect(button).toBeDisabled();
    await user.click(button);
    expect(screen.getByRole("textbox", { name: "Précisions et exclusions particulières" })).toHaveValue(exclusions);
    const message = screen.getByTestId("estimate-provisional-mentions-overflow");
    expect(message).toHaveTextContent(`il manque ${missing} caractères. Rien n'est inséré.`);
    expect(message).toHaveTextContent("raccourcissez « Établie sur » et « À confirmer selon »");
    expect(message).toHaveTextContent("retirez la déclaration des lignes dont la phrase manque");
  });
});

it("conserve les exclusions existantes jusqu’à la validation du texte corrigé", async () => {
  const user = userEvent.setup();
  const panel = <ControlledEstimateSettingsPanel initialSettings={{ ...baseSettings, exclusions: "Initial" }} />;
  const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
  const saveThroughShortcut = async () => {
    await fetch("/api/estimates/fixture", { method: "PATCH" });
    return "saved" as const;
  };
  renderHook(() => useAutoSave({ enabled: true, hasPendingChanges: false, allowManualSaveWithoutChanges: true, onSave: saveThroughShortcut }));
  const first = render(<ExclusionsProposalContext value={{ text: "Option", session: { token: "1", signal: new AbortController().signal, valid: () => true, finish: vi.fn() } }}>{panel}</ExclusionsProposalContext>);
  const proposed = screen.getByRole("textbox", { name: "Texte proposé à ajouter" });
  await user.type(proposed, " A");
  expect(screen.getByLabelText("Précisions et exclusions particulières")).toHaveValue("Initial");
  const accept = screen.getByRole("button", { name: "Ajouter aux précisions" });
  accept.focus();
  await user.keyboard("{Enter}{Control>}s{/Control}");
  expect(screen.getByLabelText("Précisions et exclusions particulières")).toHaveValue("Initial");
  expect(request).not.toHaveBeenCalled();
  await user.click(accept);
  await user.keyboard("{Control>}s{/Control}");
  expect(request).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Précisions et exclusions particulières")).toHaveValue("Initial\nOption A");
  first.unmount();
  render(panel);
  expect(screen.queryByLabelText("Texte proposé à ajouter")).toBeNull();
});
