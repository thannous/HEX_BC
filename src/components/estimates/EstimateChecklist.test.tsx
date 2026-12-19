import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EstimateChecklist } from "@/components/estimates/EstimateChecklist";
import { computeEstimateChecklist } from "@/lib/estimates/checklist";
import type { EstimateQualityFlagsByItemId } from "@/lib/estimate-quality";
import { resolveEstimateDeliveryState, type EstimateDeliveryState } from "@/lib/estimates/send-blockers";
import type { EstimateSendGatingFlag } from "@/lib/estimates/version-lifecycle-client";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

afterEach(() => cleanup());

const VERSION_ID = "version-1";
const ITEMS = Array.from({ length: 5 }, (_, index) => ({ id: `line-${index + 1}`, item_type: "line" }) as EstimateItem);
const LINES = ITEMS.map(({ id }, index) => ({ id, title: `Poste ${index + 1}` }));
const SETTINGS = { margin_multiplier: 1.3, date_devis: "2026-12-09", validite_jours: 30 };
const PDF: EstimateSendGatingFlag = {
  key: "no_pdf_generated", severity: "blocking", count: 1, itemIds: [VERSION_ID], label: "PDF absent",
  description: "Aucun document PDF n'est généré pour cette version.",
};
const PRICE: EstimateSendGatingFlag = {
  key: "missing_price", severity: "blocking", count: 1, itemIds: ["line-2"], label: "Prix manquant",
  description: "Le prix unitaire de fourniture est absent ou égal à 0.",
};
const READY: EstimateDeliveryState = { kind: "ready" };
const blocked = (...flags: EstimateSendGatingFlag[]) =>
  resolveEstimateDeliveryState({ isDraft: true, blockingFlags: flags, isChecking: false, lineCount: ITEMS.length });

function renderChecklist(options: {
  flags?: EstimateQualityFlagsByItemId; delivery?: EstimateDeliveryState; readOnly?: boolean; anomalyCount?: number;
} = {}) {
  const handlers = { onCriterionClick: vi.fn(), onShowAnomalies: vi.fn(), onShowLine: vi.fn(() => true) };
  render(
    <EstimateChecklist
      checklist={computeEstimateChecklist({ items: ITEMS, qualityFlagsByItemId: options.flags ?? {}, settings: SETTINGS })}
      anomalyCount={options.anomalyCount ?? 0}
      delivery={options.delivery ?? READY}
      readOnly={options.readOnly ?? false}
      versionId={VERSION_ID}
      projectId="affaire-1"
      sendBlockerLines={LINES}
      {...handlers}
    />
  );
  const panel = within(screen.getByTestId("estimate-checklist"));
  return {
    panel,
    calculations: within(panel.getByTestId("estimate-checklist-calculations")),
    /** « 4/5 critères validés »: the criteria met, apart from the lines each row counts. */
    count: () => panel.getByTestId("estimate-checklist-criteria-count").textContent,
    delivery: within(panel.getByTestId("estimate-checklist-delivery")),
    ...handlers,
  };
}

const criterion = (key: string) => document.querySelector(`[data-criterion="${key}"]`) as HTMLElement;

describe("EstimateChecklist", () => {
  it("counts the lines in order out of the total, on a met criterion and on an unmet one alike", () => {
    const { count } = renderChecklist({ flags: { "line-1": ["missing_price"], "line-2": ["missing_price"] } });

    expect(count()).toBe("4/5 critères validés");
    expect(criterion("quantities").textContent).toBe("Quantités5/5validé");
    expect(criterion("quantities").querySelector("button")).toBeNull();
    expect(criterion("prices").dataset.status).toBe("blocking");
    expect(criterion("prices").textContent).toBe("Coûts de fourniture3/5");
    // A criterion of the settings has no count: its icon answers.
    expect(criterion("margin_defined").textContent).toBe("Margevalidé");
  });

  it("names what an unmet criterion lacks and opens it from its row", () => {
    const { calculations, onCriterionClick } = renderChecklist({ flags: { "line-4": ["missing_quantity"] } });

    fireEvent.click(calculations.getByRole("button", { name: "Quantités, à corriger : 1 ligne sur 5 n’a pas de quantité valide." }));

    expect(onCriterionClick).toHaveBeenCalledWith(expect.objectContaining({ key: "quantities", targetItemId: "line-4" }));
  });

  // TI-855: five criteria met never read as a quote ready to send.
  it("keeps the send blocked by the missing PDF when every calculation criterion is met, with what lifts it", () => {
    const { count, delivery } = renderChecklist({ delivery: blocked(PDF) });

    expect(count()).toBe("5/5 critères validés");
    expect(delivery.getByText("Envoi bloqué")).toBeTruthy();
    expect(delivery.queryByText("Prêt à envoyer")).toBeNull();
    const row = within(delivery.getByRole("listitem"));
    expect(row.getByText("PDF absent")).toBeTruthy();
    expect(row.getByRole("button", { name: "Générer le PDF" })).toBeTruthy();
  });

  it("reads « Prêt à envoyer » only from the send control, whatever the criteria say", () => {
    const { count, delivery } = renderChecklist({ flags: { "line-1": ["missing_labor_role"] } });

    expect(count()).toBe("4/5 critères validés");
    expect(delivery.getByText("Prêt à envoyer")).toBeTruthy();
    expect(delivery.queryByRole("list")).toBeNull();
  });

  it("names each cause once: an unmet criterion carries its blocker, the send lists the others", () => {
    const { delivery } = renderChecklist({ flags: { "line-2": ["missing_price"] }, delivery: blocked(PRICE, PDF) });

    expect(criterion("prices").dataset.status).toBe("blocking");
    expect(delivery.getAllByRole("listitem").map((row) => row.dataset.blocker)).toEqual(["no_pdf_generated"]);
  });

  it("lists a blocker of the lines the criteria do not carry, with the lines it names", () => {
    const { delivery, onShowLine } = renderChecklist({ delivery: blocked(PRICE) });

    const row = within(delivery.getByRole("listitem"));
    expect(row.getByText("Prix manquant")).toBeTruthy();
    fireEvent.click(row.getByRole("link", { name: "1 ligne" }));
    expect(onShowLine).toHaveBeenCalledWith("line-2");
  });

  it("leaves a member who cannot change the draft with the reasons and no action on the send", () => {
    const { panel, delivery } = renderChecklist({ delivery: blocked(PRICE, PDF), readOnly: true });

    expect(panel.getByTestId("estimate-checklist-read-only").textContent).toBe("Lecture seule");
    expect(delivery.getByText("Envoi bloqué")).toBeTruthy();
    expect(delivery.getByText("PDF absent")).toBeTruthy();
    expect(delivery.queryByRole("button")).toBeNull();
    // Looking at the line changes nothing.
    expect(delivery.getByRole("link", { name: "1 ligne" })).toBeTruthy();
  });

  it("claims nothing while the send control has no answer", () => {
    const first = renderChecklist({ delivery: { kind: "checking" } });
    expect(first.delivery.getByText("Vérification")).toBeTruthy();
    cleanup();

    const unread = renderChecklist({ delivery: { kind: "unknown" } });
    expect(unread.delivery.getByText("Non vérifié")).toBeTruthy();
    expect(unread.delivery.queryByText("Prêt à envoyer")).toBeNull();
    cleanup();

    const issued = renderChecklist({ delivery: { kind: "issued" } });
    expect(issued.delivery.getByText("Devis émis")).toBeTruthy();
  });

  it("offers the lines in anomaly from one row, only when there are some", () => {
    expect(renderChecklist().panel.queryByTestId("estimate-checklist-anomalies")).toBeNull();
    cleanup();

    const { panel, onShowAnomalies } = renderChecklist({ anomalyCount: 3 });
    const row = panel.getByRole("button", { name: "Afficher les lignes en anomalie (3)" });
    expect(row.textContent).toBe("Anomalies3");
    fireEvent.click(row);
    expect(onShowAnomalies).toHaveBeenCalledTimes(1);
  });

  it("says each thing once: no sentence repeats the state the badges give", () => {
    const { panel } = renderChecklist({ flags: { "line-2": ["missing_price"] }, delivery: blocked(PRICE, PDF), anomalyCount: 1 });

    expect(panel.getAllByText("Envoi bloqué")).toHaveLength(1);
    expect(panel.queryByText(/critère bloquant|Priorité|en haut de la page|sera relancé/u)).toBeNull();
    expect(panel.queryByRole("progressbar")).toBeNull();
  });
});
