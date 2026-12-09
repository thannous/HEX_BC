import { describe, expect, it } from "vitest";

import { briefLaunchHold, briefLaunchNotice, waitingPiecesNotice } from "@/components/affaires/brief-launch-notice";

const base = { canConfirm: true, choicesError: false, hold: null, unavailable: null, plans: [{ state: "not_analysed" as const }] };

describe("briefLaunchNotice — why the takeoff cannot be launched with the brief", () => {
  it("says nothing when a plan can be launched", () => {
    expect(briefLaunchNotice(base)).toBeNull();
  });

  // Dogfood N32: one sentence, « Aucun plan n’est actuellement disponible… », stood for every cause and blamed the plan.
  it("never blames the plans for a launch that is not open", () => {
    expect(briefLaunchNotice({ ...base, plans: [], unavailable: "plan_launch_inactive" }))
      .toBe("Le lancement par plan est indisponible pour l’instant. Les plans du dossier ne sont pas en cause.");
    expect(briefLaunchNotice({ ...base, plans: [], unavailable: "takeoff_disabled" })).toBe("Le métré n’est pas activé pour cette entreprise.");
    expect(briefLaunchNotice({ ...base, plans: undefined, hold: "not_activated" }))
      .toBe("Le démarrage automatique du métré n’est pas activé. Les plans du dossier ne sont pas en cause.");
    expect(briefLaunchNotice({ ...base, plans: undefined, hold: "analysis_running" }))
      .toBe("Une analyse de cette affaire est déjà en cours : attendez sa fin pour lancer le métré.");
    expect(briefLaunchNotice({ ...base, plans: undefined, hold: "unread" })).toBe("L’état du métré de cette affaire n’est pas encore connu.");
  });

  it("keeps the sentence about the plans for a dossier with no plan file, where it is true", () => {
    expect(briefLaunchNotice({ ...base, plans: undefined, hold: "no_plan" }))
      .toBe("Aucun plan n’est actuellement disponible pour un lancement avec le brief.");
  });

  it("says what the plans' own state is when none is left to launch", () => {
    expect(briefLaunchNotice({ ...base, plans: [{ state: "analysed" }, { state: "analysed" }] }))
      .toBe("Tous les plans du dossier ont déjà été lus : aucun n’est à lancer avec le brief.");
    expect(briefLaunchNotice({ ...base, plans: [{ state: "analysed" }, { state: "in_progress" }] }))
      .toBe("Les plans du dossier sont déjà lus ou en cours de lecture : aucun n’est à lancer avec le brief.");
    expect(briefLaunchNotice({ ...base, plans: [] })).toBe("Aucun plan n’est actuellement disponible pour un lancement avec le brief.");
  });

  it("keeps the brief's own reasons first", () => {
    expect(briefLaunchNotice({ ...base, canConfirm: false, unavailable: "plan_launch_inactive", plans: [] }))
      .toBe("Le métré se lance une fois les quatre rubriques du brief validées.");
    expect(briefLaunchNotice({ ...base, choicesError: true, plans: undefined }))
      .toBe("Les plans et la mention de paiement doivent être relus avant le lancement.");
  });
});

describe("briefLaunchHold — the zone's own reason", () => {
  const open = { active: true, hasOptions: true, analysisRunning: false };
  it("names the first cause that holds the launch, a missing plan before the cut-off", () => {
    expect(briefLaunchHold(open)).toBeNull();
    expect(briefLaunchHold(null)).toBe("unread");
    expect(briefLaunchHold({ ...open, hasOptions: false, active: false })).toBe("no_plan");
    expect(briefLaunchHold({ ...open, active: false, analysisRunning: true })).toBe("not_activated");
    expect(briefLaunchHold({ ...open, analysisRunning: true })).toBe("analysis_running");
  });
});

describe("waitingPiecesNotice — the pieces whose analysis the confirmation waits for", () => {
  it("names the piece, or the first three of several", () => {
    expect(waitingPiecesNotice([])).toBeNull();
    expect(waitingPiecesNotice(["Réseau fictif.pdf"]))
      .toBe("« Réseau fictif.pdf » est encore à classer dans le dossier. Le brief ne se confirme pas et le métré ne se lance pas tant que cette pièce n’est pas classée ou retirée.");
    expect(waitingPiecesNotice(["A.pdf", "B.pdf", "C.pdf", "D.pdf", "E.pdf"]))
      .toBe("5 pièces sont encore à classer dans le dossier : « A.pdf », « B.pdf », « C.pdf » et 2 autres. Le brief ne se confirme pas et le métré ne se lance pas tant qu’elles ne sont pas classées ou retirées.");
    expect(waitingPiecesNotice(["A.pdf", "B.pdf"]))
      .toBe("2 pièces sont encore à classer dans le dossier : « A.pdf », « B.pdf ». Le brief ne se confirme pas et le métré ne se lance pas tant qu’elles ne sont pas classées ou retirées.");
  });
});
