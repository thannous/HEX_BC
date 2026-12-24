import { cleanup,fireEvent,render,screen,within } from "@testing-library/react";
import { afterEach,describe,expect,it,vi } from "vitest";

import { ValidationReviewPanel } from "@/components/takeoff/review/ValidationReviewPanel";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";
import { CONTROL_HOLD } from "@/lib/takeoff/control-hold";
import { currentQuantityWarnings } from "./TakeoffUnmeasuredQuantities";

function makeItem(overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    designation: "Tube PVC 100mm",
    quantity: 12,
    unit: "ml",
    confidence: 0.85,
    evidence: "ligne 3",
    source_file_name: "file.csv",
    source_page: 1,
    metadata: { category: "tuyauterie" },
    is_excluded: false,
    exclusion_reason: null,
    is_verified: true,
    verified_at: "2026-02-25T10:00:00.000Z",
    verified_by: "reviewer@example.com",
    created_at: "2026-02-25T09:00:00.000Z",
    updated_at: "2026-02-25T10:00:00.000Z",
    _dirty: false,
    _saving: false,
    _error: null,
    ...overrides,
  };
}

describe("ValidationReviewPanel", () => {
  it("separates a suspended control from a voluntary exclusion and prevents early sign-off", () => {
    const item = makeItem({ is_excluded: true, is_verified: false, exclusion_reason: CONTROL_HOLD });
    render(<ValidationReviewPanel items={[item]} onOpenApplyWizard={vi.fn()} onIncludeItem={vi.fn()}
      readiness={{ state: "ready", blockers: [], canOpen: true, message: "", guidance: null, comparisonDeferred: false }} />);
    const pending = screen.getByRole("table", { name: "En attente de contrôle" });
    expect(within(pending).getByText(item.designation)).toBeTruthy();
    expect(within(pending).queryByRole("button", { name: /Réintégrer/ })).toBeNull();
    expect(screen.queryByText("Lignes exclues")).toBeNull();
    expect(screen.getByRole("button", { name: /Envoyer au tableau/ }).hasAttribute("disabled")).toBe(true);
  });

  it("distinguishes the retained value from a truncated old warning, without guessing between duplicates", () => {
    const reason = "Repère masqué par la légende";
    const item = makeItem({ quantity: 12.5, is_verified: false, quantity_entered_by: "reviewer",
      metadata: { interrupted_control: reason } });
    const warning = "file.csv · page 1 — Tube PVC 100mm · Relevé 12 ml · Contrôle indépendant non vérifiable · Repère masqué";
    const alert = currentQuantityWarnings([warning], [item]);
    expect(alert[0]).toContain("Relevé initial 12 ml · Quantité retenue 12,5 ml");
    const ambiguous = currentQuantityWarnings([warning], [item, item])[0];
    expect(ambiguous).toContain("Relevé initial 12 ml");
    expect(ambiguous).not.toContain("12,5");
    expect(currentQuantityWarnings([warning], [{ ...item, is_verified: true }])).toEqual([]);
    expect(currentQuantityWarnings([warning], [{ ...item, is_excluded: true, exclusion_reason: CONTROL_HOLD }])).toEqual([warning]);
  });

  afterEach(() => {
    cleanup();
  });

  it("does not say all controls passed when the estimate comparison is deferred", () => {
    render(<ValidationReviewPanel items={[makeItem()]}
      readiness={{ state: "ready", blockers: [], canOpen: true, message: "", guidance: null, comparisonDeferred: true }} />);
    // The page says above that duplicates and coverage are checked at the send; here, only the lines are vouched for.
    expect(screen.queryByText(/conforme|propre/)).toBeNull();
    expect(screen.getByText("Aucune exception à traiter sur les lignes retenues.")).toBeVisible();
  });

  it("asks for proof control before validating a proof-ready Level C item", () => {
    const openEvidencePanel = vi.fn();

    render(
      <ValidationReviewPanel
        items={[
          makeItem({
            id: "level-c-ready",
            confidence: 0.42,
            is_verified: false,
          }),
        ]}
        requiresLocalizedProof
        onOpenEvidencePanel={openEvidencePanel}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Contrôler et valider" }));
    expect(openEvidencePanel).toHaveBeenCalledWith("level-c-ready");
  });

  // D13, D18f: the filter selects unverified lines with evidence and a confidence under 0,8 or none. No hypothesis (in
  // the D12 sense) exists yet, and the lines it selects are not all of medium confidence: it is « Confiance à confirmer ».
  it("names « Confiance à confirmer » the filter of unverified lines with evidence and confidence under 0,8 or none", () => {
    render(
      <ValidationReviewPanel
        items={[
          makeItem({ id: "medium", designation: "Tube cuivre 22", confidence: 0.6, is_verified: false }),
          makeItem({ id: "unknown", designation: "Tube cuivre 28", confidence: null, is_verified: false }),
          makeItem({ id: "missing-page", designation: "Tube PVC 110", source_page: null, is_verified: false }),
        ]}
        requiresLocalizedProof
      />
    );

    expect(screen.queryByText(/Hypothèse/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Confiance moyenne" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confiance à confirmer" }));
    expect(screen.getByText("Tube cuivre 22")).toBeTruthy();
    expect(screen.getByText("Tube cuivre 28")).toBeTruthy();
    expect(screen.queryByText("Tube PVC 110")).toBeNull();
  });

  // D18f, written before the fix: a line showed its score badge beside « Confiance faible » and « Confiance moyenne »
  // (0,42), or « Confiance inconnue » beside « Confiance moyenne » (no confidence): contradictory badges on one line.
  it("shows one qualitative confidence badge and explains a missing score", () => {
    render(
      <ValidationReviewPanel
        items={[
          makeItem({ id: "low", designation: "Tube cuivre 14", confidence: 0.42, is_verified: false }),
          makeItem({ id: "low-no-proof", designation: "Tube cuivre 12", confidence: 0.3, evidence: null, is_verified: false }),
          makeItem({ id: "unknown", designation: "Tube cuivre 16", confidence: null, is_verified: false }),
          makeItem({ id: "medium", designation: "Tube cuivre 18", confidence: 0.6, is_verified: false }),
        ]}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Tous les signaux" }));

    const confidenceBadges = (designation: string) =>
      within(screen.getByRole("row", { name: designation })).getAllByText(/^Confiance/).map((badge) => badge.textContent);
    expect(confidenceBadges("Tube cuivre 14")).toEqual(["Confiance faible"]);
    expect(confidenceBadges("Tube cuivre 12")).toEqual(["Confiance faible"]);
    expect(confidenceBadges("Tube cuivre 16")).toEqual(["Confiance faible · score absent"]);
    expect(confidenceBadges("Tube cuivre 18")).toEqual(["Confiance moyenne"]);
  });

  // TI-749: the badge and the filter read the level every screen shows. Way it fails: they read the score alone, and a
  // vector line read before the rule (0,9, no recorded doubts) stays « Confiance élevée », out of « Confiance à confirmer ».
  it("shows a vector line read before the rule at medium confidence and lists it to confirm", () => {
    render(
      <ValidationReviewPanel
        items={[
          makeItem({ id: "before", designation: "EF cuivre DN 22", confidence: 0.9, is_verified: false, metadata: { vector: { group_id: "g-1" } } }),
          makeItem({ id: "model", designation: "EF cuivre DN 28", confidence: 0.9, is_verified: false }),
        ]}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Tous les signaux" }));
    const confidenceBadges = (designation: string) =>
      within(screen.getByRole("row", { name: designation })).getAllByText(/^Confiance/).map((badge) => badge.textContent);
    expect(confidenceBadges("EF cuivre DN 22")).toEqual(["Confiance moyenne"]);
    expect(confidenceBadges("EF cuivre DN 28")).toEqual(["Confiance élevée"]);

    // The summary counts the lines its filter lists: one here, not none.
    const term = screen.getAllByText("Confiance à confirmer").find((label) => label.tagName === "DT");
    expect(term?.nextElementSibling?.textContent).toBe("1");

    fireEvent.click(screen.getByRole("button", { name: "Confiance à confirmer" }));
    expect(screen.getByText("EF cuivre DN 22")).toBeTruthy();
    expect(screen.queryByText("EF cuivre DN 28")).toBeNull();
  });

  // The badge of a line to confirm reads the level the grid and the evidence panel show. Way it fails: it says
  // « Confiance moyenne » for a line a failed rule makes low (its quantity cannot be observed on the plan).
  it("shows a line to confirm at the level its failed rule gives, low when the quantity is not observable", () => {
    const rule = (reason: string) => [{ rule: "R", code: "C", status: "fail" as const, reason, details: {}, acceptable: false }];
    render(
      <ValidationReviewPanel
        items={[
          makeItem({ id: "unseen", designation: "Vanne DN 20", confidence: 0.9, is_verified: false,
            rule_results: rule("Quantité non observable sur le plan (hors plan) : à saisir, jamais proposée par la lecture.") as ReviewItem["rule_results"] }),
          makeItem({ id: "series", designation: "Vanne DN 25", confidence: 0.9, is_verified: false,
            rule_results: rule("Diamètre hors série.") as ReviewItem["rule_results"] }),
        ]}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Tous les signaux" }));
    const confidenceBadges = (designation: string) =>
      within(screen.getByRole("row", { name: designation })).getAllByText(/^Confiance/).map((badge) => badge.textContent);
    expect(confidenceBadges("Vanne DN 20")).toEqual(["Confiance faible"]);
    expect(confidenceBadges("Vanne DN 25")).toEqual(["Confiance moyenne"]);
  });

  // The independent review of the redrawn review: a save's state took the place of the line's confidence and signals,
  // so a line being saved, or whose save failed, no longer said why it needed validation. Written before the fix.
  it("keeps saying a line's confidence and signals while it is saved and when its save failed", () => {
    render(
      <ValidationReviewPanel
        items={[
          makeItem({ id: "saving", designation: "Tube cuivre 14", confidence: 0.42, evidence: null, is_verified: false, _saving: true }),
          makeItem({ id: "failed", designation: "Tube cuivre 16", confidence: 0.42, evidence: null, is_verified: false,
            _error: "Sauvegarde non confirmée." }),
        ]}
      />
    );
    const saving = screen.getByRole("row", { name: "Tube cuivre 14" });
    expect(within(saving).getByText("Confiance faible")).toBeVisible();
    expect(within(saving).getByText(/Aucune preuve liée/)).toBeVisible();
    expect(within(saving).getByRole("status")).toHaveTextContent("Sauvegarde en cours…");
    const failed = screen.getByRole("row", { name: "Tube cuivre 16" });
    expect(within(failed).getByText("Confiance faible")).toBeVisible();
    expect(within(failed).getByText(/Aucune preuve liée/)).toBeVisible();
    expect(within(failed).getByRole("status")).toHaveTextContent("Sauvegarde non confirmée.");
  });

  // The second review: a refused save was cut to one line, its end (what to do) only in a tooltip.
  it("says a refused save whole, with what to do, never only in a tooltip", () => {
    const refusal = "Sauvegarde refusée : la ligne a été modifiée par un autre membre depuis l’ouverture. Rechargez la revue puis validez à nouveau.";
    render(<ValidationReviewPanel items={[makeItem({ id: "failed", designation: "Tube cuivre 18", confidence: 0.42, evidence: null,
      is_verified: false, _error: refusal })]} />);
    const row = screen.getByRole("row", { name: "Tube cuivre 18" });
    expect(within(row).getByRole("status")).toHaveTextContent(refusal);
    expect(within(row).getByText(refusal)).toBeVisible();
    expect(within(row).queryByTitle(refusal)).toBeNull();
  });

  // N80, written before the fix: a free reading's lines arrive excluded « à vérifier ». « Réintégrer » included the line,
  // which then needed only its validation: the exceptions list stayed on « À traiter d'abord » and listed nothing.
  it("lists a reintegrated line that needs only its validation, the filter following when nothing is a priority", () => {
    const excluded = makeItem({ id: "free-1", designation: "Gaine 400x200", is_verified: false, verified_at: null,
      verified_by: null, is_excluded: true, exclusion_reason: "À vérifier" });
    const onIncludeItem = vi.fn();
    const { rerender } = render(<ValidationReviewPanel items={[excluded]} onIncludeItem={onIncludeItem} />);
    fireEvent.click(within(screen.getByRole("table", { name: "Lignes exclues" })).getByRole("button", { name: "Réintégrer" }));
    expect(onIncludeItem).toHaveBeenCalledWith("free-1");

    rerender(<ValidationReviewPanel items={[{ ...excluded, is_excluded: false, exclusion_reason: null }]} onIncludeItem={onIncludeItem} />);
    const exceptions = screen.getByRole("table", { name: "Exceptions à traiter" });
    expect(within(exceptions).getByRole("row", { name: "Gaine 400x200" })).toBeVisible();
    expect(screen.queryByText("Aucune ligne pour ce filtre.")).toBeNull();
    expect(screen.getByRole("button", { name: "Tous les signaux" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps a reintegrated line in view when the filter in use would hide it", () => {
    const priority = makeItem({ id: "priority", designation: "Tube sans preuve", evidence: null, is_verified: false });
    const excluded = makeItem({ id: "free-2", designation: "Gaine 300x150", is_verified: false, verified_at: null,
      verified_by: null, is_excluded: true, exclusion_reason: "À vérifier" });
    const { rerender } = render(<ValidationReviewPanel items={[priority, excluded]} onIncludeItem={vi.fn()} />);
    expect(screen.getByRole("button", { name: "À traiter d'abord" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(screen.getByRole("table", { name: "Lignes exclues" })).getByRole("button", { name: "Réintégrer" }));

    rerender(<ValidationReviewPanel items={[priority, { ...excluded, is_excluded: false, exclusion_reason: null }]}
      onIncludeItem={vi.fn()} />);
    const exceptions = screen.getByRole("table", { name: "Exceptions à traiter" });
    expect(within(exceptions).getByRole("row", { name: "Gaine 300x150" })).toBeVisible();
    expect(within(exceptions).getByRole("row", { name: "Tube sans preuve" })).toBeVisible();
  });

  it("keeps the chosen filter when the reintegrated line is listed under it", () => {
    const priority = makeItem({ id: "priority", designation: "Tube sans preuve", evidence: null, is_verified: false });
    const excluded = makeItem({ id: "free-3", designation: "Gaine sans preuve", evidence: null, is_verified: false,
      verified_at: null, verified_by: null, is_excluded: true, exclusion_reason: "À vérifier" });
    const { rerender } = render(<ValidationReviewPanel items={[priority, excluded]} onIncludeItem={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Sans preuve" }));
    fireEvent.click(within(screen.getByRole("table", { name: "Lignes exclues" })).getByRole("button", { name: "Réintégrer" }));

    rerender(<ValidationReviewPanel items={[priority, { ...excluded, is_excluded: false, exclusion_reason: null }]}
      onIncludeItem={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Sans preuve" })).toHaveAttribute("aria-pressed", "true");
    expect(within(screen.getByRole("table", { name: "Exceptions à traiter" })).getByRole("row", { name: "Gaine sans preuve" }))
      .toBeVisible();
  });

  it("keeps the first reintegrated line in view when a second one is a priority", () => {
    const excluded = { is_verified: false, verified_at: null, verified_by: null, is_excluded: true, exclusion_reason: "À vérifier" };
    const first = makeItem({ id: "free-a", designation: "Gaine 500x250", ...excluded });
    const second = makeItem({ id: "free-b", designation: "Bouche sans preuve", evidence: null, ...excluded });
    const included = (item: ReviewItem) => ({ ...item, is_excluded: false, exclusion_reason: null });
    const { rerender } = render(<ValidationReviewPanel items={[first, second]} onIncludeItem={vi.fn()} />);
    const reinstate = (designation: string) => fireEvent.click(within(within(screen.getByRole("table", { name: "Lignes exclues" }))
      .getByRole("row", { name: designation })).getByRole("button", { name: "Réintégrer" }));
    reinstate("Gaine 500x250");
    rerender(<ValidationReviewPanel items={[included(first), second]} onIncludeItem={vi.fn()} />);
    reinstate("Bouche sans preuve");
    rerender(<ValidationReviewPanel items={[included(first), included(second)]} onIncludeItem={vi.fn()} />);

    const exceptions = screen.getByRole("table", { name: "Exceptions à traiter" });
    expect(within(exceptions).getByRole("row", { name: "Gaine 500x250" })).toBeVisible();
    expect(within(exceptions).getByRole("row", { name: "Bouche sans preuve" })).toBeVisible();
  });

  it("offers the inclusion an awaiting line waits for, its proof and its setting aside in the line's menu", async () => {
    const onOpenEvidencePanel = vi.fn();
    const onExcludeItem = vi.fn();
    const awaiting = makeItem({ id: "awaiting", designation: "Siphon de sol", is_verified: false, is_excluded: true, exclusion_reason: "À vérifier",
      metadata: { arrival_review: { category: "count", reason: "À vérifier" } } });
    render(<ValidationReviewPanel items={[awaiting]} onOpenEvidencePanel={onOpenEvidencePanel} onExcludeItem={onExcludeItem} onIncludeItem={vi.fn()} />);
    const row = within(screen.getByRole("table", { name: "Ouvrages à confirmer" })).getByRole("row", { name: "Siphon de sol" });
    expect(within(row).getByRole("button", { name: "Inclure" })).toBeEnabled();
    // Nothing is vouched for while it waits.
    expect(screen.queryByText(/Aucune exception à traiter/)).toBeNull();
    expect(screen.getByText("Confirmez ou écartez les ouvrages en attente.")).toBeVisible();

    fireEvent.click(within(row).getByRole("button", { name: "Actions pour Siphon de sol" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Ouvrir les preuves" }));
    expect(onOpenEvidencePanel).toHaveBeenCalledWith("awaiting");
    fireEvent.click(within(row).getByRole("button", { name: "Actions pour Siphon de sol" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Écarter" }));
    expect(onExcludeItem).toHaveBeenCalledWith("awaiting");
  });

  // The same review: « Revoir les écarts DPGF » had moved to the end of the aside, under both tables below 64rem.
  it("offers the DPGF gaps before the tables of lines", () => {
    render(
      <ValidationReviewPanel
        items={[makeItem({ id: "excluded", designation: "Tube cuivre 18", is_excluded: true }),
          makeItem({ id: "low", designation: "Tube cuivre 20", confidence: 0.3, is_verified: false })]}
        onOpenDpgfExceptions={vi.fn()}
      />
    );
    const action = screen.getByRole("button", { name: "Revoir les écarts DPGF" });
    for (const table of screen.getAllByRole("table")) {
      expect(action.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});
