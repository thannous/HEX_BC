import { describe, expect, it } from "vitest";
import { briefRegisterPoint } from "./register-brief";
import type { BriefRegisterPoint } from "./register";

const points: BriefRegisterPoint[] = [
  { id: "1", status: "rejected", code: "missing_cctp", text: "CCTP absent", label: "Document non fourni" },
  { id: "2", status: "open", code: "missing_bpu_dqe", text: "BPU / DQE non détecté", label: "À traiter" },
  { id: "3", status: "validated", code: "brief_vigilance", text: "Vérifier la cote", label: "Traité" },
  { id: "4", status: "open", code: "brief_vigilance", text: "Vérifier la cote", label: "À traiter" },
];

describe("rapprochement du brief avec le registre", () => {
  it("réutilise chaque décision uniquement pour le manque correspondant", () => {
    expect(briefRegisterPoint(points,"missing_elements","CCTP non détecté.")).toBe(points[0]);
    expect(briefRegisterPoint(points,"missing_elements","BPU et DQE non détectés.")).toBe(points[1]);
    expect(briefRegisterPoint(points,"missing_elements","BPU / DQE manquant")).toBe(points[1]);
    expect(briefRegisterPoint(points,"missing_elements","BPU manquant")).toBeUndefined();
    expect(briefRegisterPoint(points,"missing_elements","CCTP non fourni pour le lot 7")).toBeUndefined();
    expect(briefRegisterPoint(points,"vigilance_points","CCTP absent")).toBeUndefined();
  });

  it("privilégie une nouvelle vérification et conserve les qualifications", () => {
    expect(briefRegisterPoint(points,"vigilance_points","VÉRIFIER  la cote ")).toBe(points[3]);
    expect(briefRegisterPoint(points,"vigilance_points","Vérifier la cote du sous-sol")).toBeUndefined();
  });
});
