import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EstimateApprovalSection } from "@/components/estimates/EstimateApprovalSection";
import { EstimateSendBlockers } from "@/components/estimates/EstimateSendBlockers";
import { EstimateSendGatingDialog } from "@/components/estimates/EstimateSendGatingDialog";
import type { EstimateSendGatingFlag } from "@/lib/estimates/version-lifecycle-client";

afterEach(() => cleanup());

function flag(key: string, label: string): EstimateSendGatingFlag {
  return { key, severity: "blocking", count: 1, itemIds: ["line-1"], label, description: label };
}

function renderDialog(blockingFlags: EstimateSendGatingFlag[]) {
  render(
    <EstimateSendGatingDialog
      isOpen
      versionId={versionId}
      sendBlockerLines={orderedLines}
      isSubmitting={false}
      phaseLabel={null}
      blockingFlags={blockingFlags}
      warningFlags={[]}
      canForce
      onClose={vi.fn()}
      onConfirm={vi.fn()}
      onForceConfirm={vi.fn()}
    />
  );
}

const versionId = "version-1";
const orderedLines = [
  { id: "line-4", title: "Calorifuge" },
  { id: "line-2", title: "Vanne" },
  { id: "line-3", title: "Tube cuivre" },
  { id: "line-1", title: "Collier" },
];
const misplaced = "foreign-id";
const priceFlag = {
  ...flag("missing_price", "Prix manquant"), count: 5, itemIds: ["line-1", misplaced, "line-2", "line-3", "line-4"],
};

describe("traiter les points avant envoi", () => {
  const approval = {
    ...flag("rule_violation", "Règles métier non respectées"), itemIds: [],
    details: { violations: [{ rule_type: "require_approval", message: "Seuil dépassé" }] },
  };
  const props = {
    versionId, isOpen: true, sendBlockerLines: orderedLines, projectId: "project-2",
    isSubmitting: false, phaseLabel: null, blockingFlags: [approval], warningFlags: [], canForce: false,
  };
  function handlers() {
    return { onConfirm: vi.fn(), onForceConfirm: vi.fn(), onClose: vi.fn(), onOpenSettings: vi.fn(), onOpenVersionZero: vi.fn() };
  }

  it("place le raccourci vers la version contrôlée près du blocage, sans compter un point seul", () => {
    render(<EstimateSendGatingDialog {...props} {...handlers()} />);
    const link = screen.getByRole("link", { name: "Ouvrir la validation" });
    expect(link.closest("li")).toHaveTextContent(/Règles métier non respectées.*Seuil dépassé/);
    expect(screen.queryByText("1 point à traiter")).toBeNull();
    expect(link).toHaveAttribute("href", "/dashboard/estimates/version-1#approval");
    expect(screen.getByRole("button", { name: "Envoyer" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Forcer/ })).not.toBeInTheDocument();
  });

  it("retrouve la même version depuis le bandeau et vise la section à son montage différé", () => {
    render(<EstimateSendBlockers flags={[approval]} versionId={versionId} versionStatus="draft" lines={[]} />);
    const link = screen.getByRole("link", { name: "Ouvrir la validation" });
    const before = window.location.href;
    try {
      window.history.replaceState(null, "", link.getAttribute("href")!);
      render(<EstimateApprovalSection><button>Préparer la demande</button></EstimateApprovalSection>);
      const section = screen.getByRole("region", { name: "Approbation du devis" });
      expect(section).toHaveFocus();
      expect(window.location.hash).toBe("#" + section.id);
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("ne déduit pas une approbation de la seule catégorie, sans règle détaillée", () => {
    const compact = { ...approval, details: undefined, category: "approvals" as const };
    render(<EstimateSendBlockers flags={[compact]} versionId={versionId} versionStatus="draft" lines={[]} />);
    expect(screen.queryByRole("link", { name: "Ouvrir la validation" })).not.toBeInTheDocument();
  });

  it("propose chaque rubrique concernée une fois et ne valide rien en ouvrant la remise", () => {
    const actions = handlers();
    const mixed = { ...approval, count: 3, details: { violations: [
      { rule_type: "min_margin", action: "require_approval" }, { rule_type: "max_discount" }, { rule_type: "max_discount" },
    ] } };
    render(<EstimateSendGatingDialog {...props} {...actions} blockingFlags={[mixed]} />);
    expect(screen.getByRole("link", { name: "Ouvrir la validation" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revoir les prix" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Revoir la remise" }));
    expect(actions.onOpenSettings).toHaveBeenCalledExactlyOnceWith("discount");
    expect(actions.onClose).toHaveBeenCalledOnce();
    expect(actions.onConfirm).not.toHaveBeenCalled();
    expect(actions.onForceConfirm).not.toHaveBeenCalled();
  });

  it("oriente les preuves manquantes vers les métrés et garde le message de la règle", () => {
    const evidence = { ...approval, details: { unavailable_signals: [
      { rule_type: "takeoff_evidence_coverage_min", message: "Preuves à compléter" },
    ] } };
    render(<EstimateSendGatingDialog {...props} {...handlers()} blockingFlags={[evidence]} />);
    expect(screen.getByText(/Preuves à compléter/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Métrés de l’affaire" })).toHaveAttribute("href", "/dashboard/affaires/project-2?view=takeoff");
    expect(screen.queryByRole("link", { name: "Ouvrir la validation" })).not.toBeInTheDocument();
  });

  it("explique le contrôle indisponible sans proposer une correction sans rapport", () => {
    const unavailable = { ...approval, details: { unavailable_signals: [
      { rule_type: "critical_exceptions_max", action: "block", message: "Comptage indisponible" },
    ] } };
    render(<EstimateSendGatingDialog {...props} {...handlers()} blockingFlags={[unavailable]} />);
    expect(screen.getByText(/Comptage indisponible/)).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("propose de préparer le PDF et de revoir la V0 sans envoyer", () => {
    const actions = handlers();
    render(<EstimateSendGatingDialog {...props} {...actions} blockingFlags={[
      flag("no_pdf_generated", "PDF absent"), flag("version_zero_review_pending", "V0 à revoir"),
    ]} />);
    expect(screen.getByRole("button", { name: "Générer le PDF" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Revoir la version zéro" }));
    expect(actions.onOpenVersionZero).toHaveBeenCalledOnce();
    expect(actions.onClose).toHaveBeenCalledOnce();
    expect(actions.onConfirm).not.toHaveBeenCalled();
  });

  it("ne permet pas de quitter la vérification en cours par un raccourci", () => {
    render(<EstimateSendGatingDialog {...props} {...handlers()} isSubmitting />);
    expect(screen.queryByRole("link", { name: "Ouvrir la validation" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ouvrir la validation" })).toBeDisabled();
  });
});

describe("the lines of the send check", () => {
  it.each([
    { flags: [priceFlag], title: "Un point bloque l’envoi." },
    { flags: [priceFlag, flag("no_pdf_generated", "PDF absent")], title: "2 points bloquent l’envoi." },
  ])("affiche uniquement le compteur avant ouverture ($title)", async ({ flags, title }) => {
    render(<EstimateSendBlockers collapsible versionId={versionId} versionStatus="draft" lines={orderedLines} flags={flags} />);
    const trigger = screen.getByRole("button", { name: title });
    expect(trigger).toHaveTextContent(String(flags.length));
    expect(screen.queryByText(title)).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect((await screen.findByRole("list", { name: "Points bloquant l’envoi" })).children).toHaveLength(flags.length);
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
  });

  it.each([[], [priceFlag]])("ouvre la revue sans confirmer ni forcer l’envoi", (...flags) => {
    const onConfirm = vi.fn(), onForceConfirm = vi.fn(), onClose = vi.fn(), onReviewBeforeSend = vi.fn();
    render(<EstimateSendGatingDialog isOpen versionId={versionId} sendBlockerLines={orderedLines}
      isSubmitting={false} phaseLabel={null} blockingFlags={flags} warningFlags={[]} canForce
      onClose={onClose} onReviewBeforeSend={onReviewBeforeSend} onConfirm={onConfirm} onForceConfirm={onForceConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Revue de fin d’étude" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onReviewBeforeSend).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onForceConfirm).not.toHaveBeenCalled();
  });
  it.each(["dialogue", "encart"])("shows the first three titles in estimate order and opens the first line (%s)", (surface) => {
    const onShowLine = vi.fn(() => true);
    if (surface === "dialogue") {
      render(
        <EstimateSendGatingDialog
          versionId={versionId}
          sendBlockerLines={orderedLines}
          isOpen
          isSubmitting={false}
          phaseLabel={null}
          blockingFlags={[priceFlag]}
          onShowLine={onShowLine}
          warningFlags={[]}
          canForce
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          onForceConfirm={vi.fn()}
        />
      );
    } else {
      render(<EstimateSendBlockers
        versionId={versionId}
        versionStatus="draft"
        lines={orderedLines}
        flags={[priceFlag]}
        onShowLine={onShowLine}
      />);
    }

    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Calorifuge", "Vanne", "Tube cuivre",
    ]);
    expect(screen.getByText(/et 1 autre/)).toBeInTheDocument();
    expect(screen.queryByText(/foreign-id|line-1|Collier/)).not.toBeInTheDocument();
    const correction = screen.getByRole("link", { name: "Calorifuge" });
    expect(correction).toHaveAttribute("href", "/dashboard/estimates/version-1/edit?focusItemId=line-4");
    fireEvent.click(correction);
    expect(onShowLine).toHaveBeenCalledExactlyOnceWith("line-4");
  });
});

describe("complete line lists in the send dialog", () => {
  const lines = [...orderedLines, { id: "line-5", title: "Clapet" }];
  const itemIds = lines.map(({ id }) => id).reverse();

  it("offers all five exclusion forms and then allows an administrator to force another blocker", async () => {
    const saved = vi.fn();
    const force = vi.fn();
    function DialogWithReasons() {
      const [outstanding, setOutstanding] = useState(itemIds);
      const blocking = [{ ...priceFlag, itemIds: [] }];
      return (
        <EstimateSendGatingDialog
          isOpen isSubmitting={false} phaseLabel={null} versionId={versionId}
          blockingFlags={outstanding.length > 0
            ? [{ ...flag("excluded_without_reason", "Motifs manquants"), itemIds: outstanding, count: outstanding.length }, ...blocking]
            : blocking}
          warningFlags={[]} canForce sendBlockerLines={lines}
          onSaveStatusReason={async (id, reason) => {
            saved(id, reason);
            setOutstanding((previous) => previous.filter((itemId) => itemId !== id));
          }}
          onClose={vi.fn()} onConfirm={vi.fn()} onForceConfirm={force}
        />
      );
    }
    render(<DialogWithReasons />);

    expect(screen.getAllByRole("combobox").map((select) => select.getAttribute("aria-label")))
      .toEqual(lines.map(({ title }) => `Motif interne pour ${title}`));
    expect(screen.queryByText(/et 2 autres/)).not.toBeInTheDocument();
    for (const { title } of lines) {
      expect(screen.queryByRole("button", { name: "Forcer l'envoi" })).not.toBeInTheDocument();
      fireEvent.change(screen.getByRole("combobox", { name: `Motif interne pour ${title}` }), {
        target: { value: "client_supplied" },
      });
      const submit = screen.getByRole("button", { name: `Enregistrer le motif de ${title}` });
      fireEvent.click(submit);
      await waitFor(() => expect(submit).not.toBeInTheDocument());
    }
    expect(saved.mock.calls).toEqual(lines.map(({ id }) => [id, { code: "client_supplied", note: null }]));
    fireEvent.click(screen.getByRole("button", { name: "Forcer l'envoi" }));
    expect(force).toHaveBeenCalledOnce();
  });

  it("keeps the form for a flagged row with no local title and submits its ID without displaying it", async () => {
    const save = vi.fn(async () => true);
    render(<EstimateSendGatingDialog
      isOpen isSubmitting={false} phaseLabel={null} versionId={versionId}
      blockingFlags={[{ ...flag("excluded_without_reason", "Motifs manquants"), itemIds: [versionId, "unloaded-line"] }]}
      warningFlags={[]} canForce sendBlockerLines={[]}
      onSaveStatusReason={save} onClose={vi.fn()} onConfirm={vi.fn()} onForceConfirm={vi.fn()}
    />);

    fireEvent.change(screen.getByRole("combobox", { name: "Motif interne pour Ligne sans titre" }), {
      target: { value: "client_supplied" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer le motif de Ligne sans titre" }));
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith("unloaded-line", { code: "client_supplied", note: null }));
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    expect(screen.queryByText(/unloaded-line/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Corriger dans l’éditeur" })).not.toBeInTheDocument();
  });

  it.each([
    ["offer_reserve_declared", "reserve", "warning", true],
    ["provisional_quantity_mention_missing", "provisional", "blocking", true],
    ["takeoff_hypothesis_without_mention", "hypothesis", "warning", false],
    ["offer_choice_unreadable", "unreadable-choice", "blocking", false],
  ] as const)("lists all the lines and their available details for %s", (key, testId, severity, showsDescription) => {
    const detailed = lines.map((line) => ({ ...line, description: `Détail de ${line.title}` }));
    const point = { ...flag(key, "Lignes de l’offre"), itemIds, count: itemIds.length, severity };
    render(<EstimateSendGatingDialog
      isOpen isSubmitting={false} phaseLabel={null} versionId={versionId}
      blockingFlags={severity === "blocking" ? [point] : []}
      warningFlags={severity === "warning" ? [point] : []}
      canForce sendBlockerLines={lines} reserveLines={detailed}
      onClose={vi.fn()} onConfirm={vi.fn()} onForceConfirm={vi.fn()}
    />);

    const entries = screen.getAllByTestId(`estimate-send-gating-${testId}-line`);
    expect(entries).toHaveLength(detailed.length);
    detailed.forEach(({ title, description }, index) => {
      const entry = within(entries[index]!);
      expect(entry.getByText(title)).toBeInTheDocument();
      if (showsDescription) expect(entry.getByText(description)).toBeInTheDocument();
    });
    expect(screen.queryByText(/et 2 autres/)).not.toBeInTheDocument();
  });
});

describe("EstimateSendGatingDialog", () => {
  it("offers an administrator the override for ordinary blockers", () => {
    renderDialog([flag("missing_price", "Prix manquant")]);
    expect(screen.getByRole("button", { name: "Forcer l'envoi" })).toBeInTheDocument();
  });

  // TI-682 (D25): a « Non chiffrée » line is classified before sending; no override is offered while one remains.
  it("withholds the override while a « Non chiffrée » line is still to classify", () => {
    renderDialog([flag("missing_price", "Prix manquant"), flag("not_priced_unclassified", "Lignes non chiffrées à classer")]);
    expect(screen.queryByRole("button", { name: "Forcer l'envoi" })).not.toBeInTheDocument();
    expect(screen.getByText(/Forçage indisponible : il reste une ligne à classer/)).toBeInTheDocument();
    // TI-682, lot C, PR 4: the honest way out is named.
    expect(screen.getByText(/un administrateur y déclare une réserve/)).toBeInTheDocument();
  });
  // TI-682, lot C (D25): an excluded necessary service says why before it leaves. The send window lists the lines and
  // takes the reason on the spot; no override is offered while one remains.
  describe("lines excluded without an internal reason", () => {
    const reasonFlag: EstimateSendGatingFlag = {
      key: "excluded_without_reason", severity: "blocking", count: 1, itemIds: ["line-1"],
      label: "Motif interne d'exclusion à saisir", description: "À justifier",
    };
    const reasonLines = [{ id: "line-1", title: "Calorifuge des réseaux", statusLabel: "Hors lot" }];
    function renderReasonDialog(onSaveStatusReason = vi.fn(async () => true)) {
      render(
        <EstimateSendGatingDialog
          isOpen
          isSubmitting={false}
          phaseLabel={null}
          blockingFlags={[flag("missing_price", "Prix manquant"), reasonFlag]}
          warningFlags={[]}
          canForce
          statusReasonLines={reasonLines}
          sendBlockerLines={reasonLines}
          versionId={versionId}
          onSaveStatusReason={onSaveStatusReason}
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          onForceConfirm={vi.fn()}
        />
      );
      return onSaveStatusReason;
    }

    it("withholds the override and names each line by its title and status", () => {
      renderReasonDialog();
      expect(screen.queryByRole("button", { name: "Forcer l'envoi" })).not.toBeInTheDocument();
      expect(screen.getByText(/Forçage indisponible : il reste .* un motif/)).toBeInTheDocument();
      expect(screen.getByTestId("estimate-send-gating-status-reason-line")).toHaveTextContent("Calorifuge des réseaux");
      expect(screen.getByText("Hors lot")).toBeInTheDocument();
      expect(screen.getByText(/jamais transmis au client/)).toBeInTheDocument();
    });

    it("saves the reason entered on the spot, and refuses a note the database would refuse", async () => {
      const save = renderReasonDialog();
      const code = screen.getByRole("combobox", { name: "Motif interne pour Calorifuge des réseaux" });
      const note = screen.getByRole("textbox", { name: "Précision du motif pour Calorifuge des réseaux" });
      const submit = screen.getByRole("button", { name: "Enregistrer le motif de Calorifuge des réseaux" });

      fireEvent.change(code, { target: { value: "other" } });
      fireEvent.change(note, { target: { value: "court" } });
      fireEvent.click(submit);
      expect(await screen.findByText(/Le motif « Autre » se précise en 10 à 500 caractères/)).toBeInTheDocument();
      expect(save).not.toHaveBeenCalled();

      fireEvent.change(code, { target: { value: "client_supplied" } });
      fireEvent.change(note, { target: { value: "  Fourni par le maître d'ouvrage  " } });
      fireEvent.click(submit);
      await waitFor(() => expect(save).toHaveBeenCalledWith("line-1", {
        code: "client_supplied", note: "Fourni par le maître d'ouvrage",
      }));
    });

    it("offers no entry to a reader who cannot write the line", () => {
      render(
        <EstimateSendGatingDialog
          isOpen
          isSubmitting={false}
          phaseLabel={null}
          blockingFlags={[reasonFlag]}
          warningFlags={[]}
          canForce={false}
          statusReasonLines={reasonLines}
          sendBlockerLines={reasonLines}
          versionId={versionId}
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          onForceConfirm={vi.fn()}
        />
      );
      expect(screen.getByText("Calorifuge des réseaux")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Enregistrer le motif/ })).not.toBeInTheDocument();
    });
  });

  // TI-682, lot C, PR 4 (D10, D28): the written reserve. The issuer sees each reserve and its basis; a reserve with empty
  // limits is written, never forced.
  describe("written reserves", () => {
    const reserveLines = [
      { id: "line-1", title: "Réseau enterré", description: "Devis privé (hors marché public) — À chiffrer après relevé" },
      { id: "line-2", title: "Calorifuge", description: "Quantités indicatives selon le règlement de la consultation — "
        + "Question posée à l'acheteur : RC article 5.2" },
    ];
    const declared: EstimateSendGatingFlag = { key: "offer_reserve_declared", severity: "warning", count: 2,
      itemIds: ["line-1", "line-2"], label: "Réserves écrites dans l'offre", description: "Vérifiez la base de chaque réserve." };
    const limits: EstimateSendGatingFlag = { key: "offer_limits_required", severity: "blocking", count: 2,
      itemIds: ["line-1", "line-2"], label: "Précisions et limites de prestation à rédiger", description: "À rédiger" };
    function renderReserveDialog(blocking: EstimateSendGatingFlag[], onOpenLimits?: () => void) {
      const onConfirm = vi.fn();
      render(
        <EstimateSendGatingDialog
          isOpen
          isSubmitting={false}
          phaseLabel={null}
          blockingFlags={blocking}
          warningFlags={[declared]}
          canForce
          reserveLines={reserveLines}
          sendBlockerLines={reserveLines}
          versionId={versionId}
          onOpenLimits={onOpenLimits}
          onClose={vi.fn()}
          onConfirm={onConfirm}
          onForceConfirm={vi.fn()}
        />
      );
      return onConfirm;
    }

    it("lists each reserved line with its basis and reason, and lets the offer leave once the limits are written", () => {
      const onConfirm = renderReserveDialog([]);
      expect(screen.getByText("Réseau enterré")).toBeInTheDocument();
      expect(screen.getByText("Devis privé (hors marché public) — À chiffrer après relevé")).toBeInTheDocument();
      expect(screen.getByText(/RC article 5\.2/)).toBeInTheDocument();
      expect(screen.getByText(/En marché public à prix global et forfaitaire, une réserve peut rendre l'offre irrégulière/))
        .toBeInTheDocument();
      expect(screen.queryByText(/line-1/)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Envoyer" }));
      expect(onConfirm).toHaveBeenCalled();
    });

    it("withholds the override while the limits are empty, and opens them to write on request", () => {
      const open = vi.fn();
      renderReserveDialog([flag("missing_price", "Prix manquant"), limits], open);
      expect(screen.queryByRole("button", { name: "Forcer l'envoi" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Envoyer" })).toBeDisabled();
      expect(screen.getByText(/Forçage indisponible : il reste .* une précision à écrire/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Rédiger les précisions" }));
      expect(open).toHaveBeenCalledTimes(1);
    });

    it("offers no writing to a reader who cannot write the limits", () => {
      renderReserveDialog([limits]);
      expect(screen.queryByRole("button", { name: "Rédiger les précisions" })).not.toBeInTheDocument();
    });
  });

  // TI-682, lot C, PR 5: a provisional quantity leaves only with its sentence in the limits text. When that text can no
  // longer receive the missing sentences, the window says how many characters are missing and what actually unblocks.
  describe("provisional quantities", () => {
    const missing = (details?: Record<string, unknown>): EstimateSendGatingFlag => ({
      key: "provisional_quantity_mention_missing", severity: "blocking", count: 1, itemIds: ["line-1"],
      label: "Mention « quantité provisionnelle » à écrire", description: "À écrire", ...(details ? { details } : {}) });
    const lines = [{ id: "line-1", title: "Calorifuge", description: "Calorifuge : quantité provisionnelle de 12 ml, établie "
      + "sur le plan CVC, à confirmer selon le relevé." }];
    function renderProvisional(flagValue: EstimateSendGatingFlag) {
      render(
        <EstimateSendGatingDialog
          isOpen
          isSubmitting={false}
          phaseLabel={null}
          blockingFlags={[flagValue]}
          warningFlags={[]}
          canForce
          reserveLines={lines}
          sendBlockerLines={lines}
          versionId={versionId}
          onOpenLimits={vi.fn()}
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          onForceConfirm={vi.fn()}
        />
      );
    }

    it("lists the sentence each line asks, without override", () => {
      renderProvisional(missing());
      expect(screen.getByText(/quantité provisionnelle de 12 ml/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Forcer l'envoi" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("estimate-send-gating-provisional-overflow")).not.toBeInTheDocument();
    });

    it("says how many characters the limits text lacks and what unblocks the offer", () => {
      renderProvisional(missing({ limits_overflow: { missing_characters: 572, limit: 5000 } }));
      const message = screen.getByTestId("estimate-send-gating-provisional-overflow");
      expect(message).toHaveTextContent("il manque 572 caractères sur 5000.");
      expect(message).toHaveTextContent("raccourcissez « Établie sur » et « À confirmer selon »");
      expect(message).toHaveTextContent("allégez le reste des précisions");
      expect(message).toHaveTextContent("retirez la déclaration des lignes dont la phrase manque");
      expect(screen.queryByRole("button", { name: "Forcer l'envoi" })).not.toBeInTheDocument();
    });

    it("names by title the lines whose declared choice cannot be read, without override", () => {
      renderProvisional({ key: "offer_choice_unreadable", severity: "blocking", count: 1, itemIds: ["line-1"],
        label: "Choix d'offre illisible", description: "Un administrateur la déclare de nouveau depuis la ligne." });
      expect(screen.getByTestId("estimate-send-gating-unreadable-choice-line")).toHaveTextContent("Calorifuge");
      expect(screen.queryByText(/line-1/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Forcer l'envoi" })).not.toBeInTheDocument();
    });
  });
});
