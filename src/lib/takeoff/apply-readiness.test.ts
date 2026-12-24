import { describe, expect, it } from "vitest";

import { takeoffApplyReadiness, type TakeoffApplyReadinessInput } from "@/lib/takeoff/apply-readiness";

// The review's panels and readiness bar read one readiness: whether the send dialog may open, whether the admin may
// force guard-blocked lines, and what the review says next. Each case pins what the review showed before this function
// gathered the computation that the page and its panels spread between them.

const READY: TakeoffApplyReadinessInput = {
  jobStatus: "completed",
  includedCount: 3,
  hasDirtyOrSaving: false,
  hasSaveErrors: false,
  hasBlockingAnomalies: false,
  dpgfPending: false,
  dpgfError: false,
  dpgfExceptions: false,
  guardBlockedCount: 0,
  isAdmin: false,
};

describe("takeoffApplyReadiness", () => {
  // Lot 2 M2: a takeoff of an affaire without a version may be sent (the preview chooses the destination); its
  // comparison with an estimate stays deferred until then, and the review says so instead of an all-clear.
  it("opens the send of a takeoff without a version, its comparison with the estimate deferred", () => {
    expect(takeoffApplyReadiness({ ...READY, hasDestination: false })).toEqual({
      state: "ready",
      canOpen: true,
      blockers: [],
      message: "Vérifiez l’aperçu, puis confirmez l’envoi.",
      guidance: null,
      comparisonDeferred: true,
    });
    expect(takeoffApplyReadiness({ ...READY, hasDestination: false, canEdit: false })).toMatchObject({
      state: "blocked", canOpen: false, blockers: ["read_only"], comparisonDeferred: true });
  });

  it("is ready when every condition is met and the guard passes", () => {
    expect(takeoffApplyReadiness(READY)).toEqual({
      state: "ready",
      canOpen: true,
      blockers: [],
      message: "Vérifiez l’aperçu, puis confirmez l’envoi.",
      guidance: null,
      comparisonDeferred: false,
    });
  });

  it("names the first blocker in the review's order and lists them all", () => {
    const readiness = takeoffApplyReadiness({
      ...READY,
      hasSaveErrors: true,
      dpgfExceptions: true,
      hasDirtyOrSaving: true,
    });
    expect(readiness.state).toBe("blocked");
    expect(readiness.canOpen).toBe(false);
    expect(readiness.blockers).toEqual(["saving", "save_errors", "dpgf_exceptions"]);
    expect(readiness.message).toBe("Enregistrement en cours : l’envoi attend la fin.");
  });

  it.each([
    [{ jobStatus: "applied" }, "Ce métré a déjà été envoyé au devis."],
    [{ includedCount: 0 }, "Aucune ligne retenue : réintégrez-en au moins une avant l’envoi."],
    [{ hasSaveErrors: true }, "Corrigez les lignes en erreur avant l’envoi."],
    [{ hasBlockingAnomalies: true }, "Corrigez les anomalies bloquantes avant l’envoi."],
    [{ dpgfPending: true }, "Rapprochement DPGF en cours de chargement."],
    [
      { dpgfError: true },
      "Rapprochement DPGF non lu. Rechargez la revue avant l’envoi.",
    ],
    [
      { dpgfExceptions: true },
      "Des rapprochements DPGF restent à trancher dans la revue détaillée.",
    ],
  ] satisfies Array<[Partial<TakeoffApplyReadinessInput>, string]>)("blocks %o with its message", (change, message) => {
    const readiness = takeoffApplyReadiness({ ...READY, ...change });
    expect(readiness.state).toBe("blocked");
    expect(readiness.canOpen).toBe(false);
    expect(readiness.message).toBe(message);
  });

  it("blocks a takeoff that is not completed without a message of its own", () => {
    const readiness = takeoffApplyReadiness({ ...READY, jobStatus: "running" });
    expect(readiness).toMatchObject({ state: "blocked", canOpen: false, blockers: [] });
    expect(readiness.message).toBe(takeoffApplyReadiness(READY).message);
  });

  it("keeps the dialog closed to a non-admin while the guard blocks lines", () => {
    expect(takeoffApplyReadiness({ ...READY, guardBlockedCount: 2 })).toEqual({
      state: "blocked",
      canOpen: false,
      blockers: [],
      message:
        "2 lignes à contrôler avant l’envoi : preuve à compléter ou règle à trancher.",
      guidance: null,
      comparisonDeferred: false,
    });
  });

  it("lets an admin open the dialog to justify the guard-blocked lines", () => {
    const one = takeoffApplyReadiness({ ...READY, guardBlockedCount: 1, isAdmin: true });
    expect(one).toEqual({
      state: "admin_may_force",
      canOpen: true,
      blockers: [],
      message: "1 ligne reste à trancher : dans la revue ciblée, ou avec un motif à l’envoi.",
      guidance: "1 ligne reste à trancher : dans la revue ciblée, ou avec un motif à l’envoi.",
      comparisonDeferred: false,
    });
    expect(takeoffApplyReadiness({ ...READY, guardBlockedCount: 3, isAdmin: true }).guidance).toBe(
      "3 lignes restent à trancher : dans la revue ciblée, ou avec un motif chacune à l’envoi."
    );
  });

  it("keeps the admin's guidance while another blocker keeps the dialog closed", () => {
    const readiness = takeoffApplyReadiness({ ...READY, guardBlockedCount: 2, isAdmin: true, hasDirtyOrSaving: true });
    expect(readiness.state).toBe("admin_may_force");
    expect(readiness.canOpen).toBe(false);
    expect(readiness.message).toBe("Enregistrement en cours : l’envoi attend la fin.");
    expect(readiness.guidance).toBe(
      "2 lignes restent à trancher : dans la revue ciblée, ou avec un motif chacune à l’envoi."
    );
  });
});
