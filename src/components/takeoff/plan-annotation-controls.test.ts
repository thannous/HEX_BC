// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { attachPlanAnnotationControls, type PlanAnnotationChoice } from "./plan-annotation-controls";

const target = { surfaceId: "plan-test", targetId: "point-1" };
function emit(element: HTMLElement, callback: string, value: unknown, action = "preview", virtualTarget: unknown = target) {
  element.dispatchEvent(new CustomEvent("oaiannotationcontrolchange", {
    bubbles: true, detail: { callback, value, action, virtualTarget },
  }));
}

function mount() {
  const element = document.body.appendChild(document.createElement("canvas"));
  const dispose = vi.fn();
  const registerControls = vi.fn(() => ({ dispose }));
  const onPreview = vi.fn<(choice: PlanAnnotationChoice | null) => void>();
  Object.defineProperty(document, "oai", { configurable: true, value: { annotation: { registerControls } } });
  const controls = attachPlanAnnotationControls(element, onPreview)!;
  controls.select(target.targetId);
  return { element, dispose, registerControls, onPreview, controls };
}

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document, "oai");
  vi.unstubAllGlobals();
});

describe("Contrôles du repère en mode annotation de ChatGPT", () => {
  it("propose un repère facultatif et la taille dans l’unité de la commande de plan", () => {
    const { element, registerControls, onPreview } = mount();
    expect(registerControls).toHaveBeenCalledExactlyOnceWith({
      targets: element, controlsMode: "replace", controlsHeading: "Repère sur le plan",
      controls: [
        {
          type: "select", callback: "planForme", label: "Forme du repère", currentValue: "aucun",
          options: [
            { label: "Aucun", value: "aucun" },
            { label: "Cercle", value: "entourer" },
            { label: "Rectangle", value: "encadrer" },
            { label: "Losange", value: "losange" },
          ],
        },
        {
          type: "range", callback: "planTaille", label: expect.stringContaining("% du petit côté"),
          currentValue: 6, min: 1, max: 30, step: 1,
        },
      ],
    });
    expect(onPreview).not.toHaveBeenCalled();
  });

  it("compare et restaure chaque contrôle sans cumuler les changements", () => {
    const { element, onPreview } = mount();
    emit(element, "planTaille", 3);
    expect(onPreview).not.toHaveBeenCalled();
    emit(element, "planForme", "entourer");
    emit(element, "planForme", "entourer");
    emit(element, "planTaille", 6, "preview-original");
    emit(element, "planForme", "aucun", "preview-original");
    emit(element, "planForme", "encadrer");
    emit(element, "planTaille", 3);
    emit(element, "planForme", "aucun", "reset");
    emit(element, "planTaille", 6, "reset");
    emit(element, "planForme", "losange");
    expect(onPreview.mock.calls.map(([state]) => state)).toEqual([
      { targetId: "point-1", forme: "entourer", taille: 3 },
      { targetId: "point-1", forme: "entourer", taille: 6 },
      null,
      { targetId: "point-1", forme: "encadrer", taille: 6 },
      { targetId: "point-1", forme: "encadrer", taille: 3 },
      null,
      { targetId: "point-1", forme: "losange", taille: 6 },
    ]);
  });

  it("ne reporte ni l’aperçu ni une remise à zéro tardive sur la sélection suivante", () => {
    const { element, controls, onPreview } = mount();
    emit(element, "planForme", "entourer");
    emit(element, "planTaille", 30);
    controls.select("point-1");
    expect(onPreview).toHaveBeenCalledTimes(2);
    controls.select("point-2");
    expect(onPreview).toHaveBeenLastCalledWith(null);
    const second = { ...target, targetId: "point-2" };
    emit(element, "planForme", "encadrer", "preview", second);
    emit(element, "planForme", "aucun", "reset");
    emit(element, "planTaille", 15, "preview", { ...second, surfaceId: "autre-plan" });
    expect(onPreview).toHaveBeenCalledTimes(4);
    expect(onPreview).toHaveBeenLastCalledWith({ targetId: "point-2", forme: "encadrer", taille: 6 });
    controls.select(null);
    emit(element, "planForme", "entourer", "preview", second);
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });

  it("ignore les événements DOM, les mauvaises cibles et les valeurs hors contrat", () => {
    const { element, onPreview } = mount();
    element.dispatchEvent(new Event("oaiannotationcontrolchange"));
    emit(element.appendChild(document.createElement("span")), "planForme", "entourer");
    emit(element, "planForme", "entourer", "preview", null);
    emit(element, "planForme", "entourer", "preview", { targetId: "point-1" });
    emit(element, "planForme", "entourer", "preview", { ...target, targetId: "point-2" });
    emit(element, "planForme", "entourer", "enregistrer");
    emit(element, "autre", "entourer");
    emit(element, "planForme", "triangle");
    expect(onPreview).not.toHaveBeenCalled();
    emit(element, "planForme", "entourer");
    for (const value of ["8", NaN, Infinity, -1, 0, 0.1, 5.5, 31, null, { taille: 9 }]) emit(element, "planTaille", value);
    expect(onPreview).toHaveBeenCalledExactlyOnceWith({ targetId: "point-1", forme: "entourer", taille: 6 });
  });

  it("retire l’aperçu lors du démontage même si l’API du navigateur est révoquée", () => {
    const { element, onPreview, controls, dispose } = mount();
    emit(element, "planForme", "losange");
    dispose.mockImplementation(() => { throw new Error("Accès désactivé"); });
    element.remove();
    controls.dispose();
    controls.dispose();
    controls.select(target.targetId);
    emit(element, "planForme", "entourer");
    expect(dispose).toHaveBeenCalledOnce();
    expect(onPreview).toHaveBeenCalledTimes(2);
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });

  it("laisse le plan utilisable sans API, en contexte non sécurisé ou si l’enregistrement échoue", () => {
    const element = document.body.appendChild(document.createElement("canvas"));
    const preview = vi.fn();
    const attach = () => attachPlanAnnotationControls(element, preview);
    expect(attach()).toBeNull();
    const registerControls = vi.fn(() => { throw new Error("Limite atteinte"); });
    Object.defineProperty(document, "oai", { configurable: true, value: { annotation: { registerControls } } });
    vi.stubGlobal("isSecureContext", false);
    expect(attach()).toBeNull();
    vi.unstubAllGlobals();
    expect(attach()).toBeNull();
    element.remove();
    expect(attach()).toBeNull();
    expect(registerControls).toHaveBeenCalledOnce();
    emit(element, "planForme", "entourer");
    expect(preview).not.toHaveBeenCalled();
  });
});
