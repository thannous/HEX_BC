// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { attachPlanAnnotationSurface, type PlanAnnotationHit, type PlanAnnotationScene } from "./plan-annotation-surface";

type Target = { id: string; metadata: Record<string, unknown>; rect: { x: number; y: number; width: number; height: number } };
type Registration = {
  element: HTMLElement;
  hitTest(input: { clientX: number; clientY: number; signal?: AbortSignal }): Target | null;
  renderSelection(state: { hoveredId: string | null; selectedId: string | null }): void;
};

function browser() {
  const element = document.createElement("canvas");
  document.body.append(element);
  const position = vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(-100, 40, 1000, 500));
  const handle = { invalidate: vi.fn(), dispose: vi.fn() };
  const registerSurface = vi.fn<(options: Registration) => typeof handle>(() => handle);
  Object.defineProperty(document, "oai", { configurable: true, value: { annotation: { registerSurface } } });
  let scene: PlanAnnotationScene | null = { page: 2, repere: "visite", mark: null };
  const read = () => scene;
  const show = vi.fn<(hit: PlanAnnotationHit | null) => void>();
  const revoked = vi.fn();
  const attach = () => attachPlanAnnotationSurface(element, read, show, revoked);
  return { element, position, handle, registerSurface, show, attach, revoked, publish: (next: PlanAnnotationScene | null) => { scene = next; } };
}

function mounted() {
  const dom = browser();
  const api = dom.attach();
  if (!api) throw new Error("Surface indisponible");
  const registration = dom.registerSurface.mock.calls[0][0];
  expect(registration.element).toBe(dom.element);
  const at = (clientX: number, clientY: number, signal?: AbortSignal) => registration.hitTest({ clientX, clientY, signal });
  const render = (hoveredId: string | null, selectedId: string | null) => registration.renderSelection({ hoveredId, selectedId });
  return { ...dom, api, at, render };
}

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document, "oai");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Sélection d’un point de la feuille dans ChatGPT", () => {
  it("convertit les pixels CSS du dessin en pourcentages, même après déplacement et zoom", () => {
    const { at, api, handle, position } = mounted();
    const first = at(213.8, 243.55)!;
    expect(first.metadata).toEqual({ x: 31.38, y: 40.71, page: 2, repere: "visite" });
    expect(first.rect.x + first.rect.width / 2).toBeCloseTo(213.8);
    expect(first.rect.y + first.rect.height / 2).toBeCloseTo(243.55);
    position.mockReturnValue(new DOMRect(-300, -100, 2000, 1000));
    api.invalidate();
    expect(handle.invalidate).toHaveBeenCalledOnce();
    const after = at(327.6, 307.1)!;
    expect(after.id).toBe(first.id);
    expect(after.metadata).toEqual(first.metadata);
    expect(after.rect.x + after.rect.width / 2).toBeCloseTo(327.6);
  });

  it("écarte l’extérieur, les coordonnées invalides, une lecture annulée et une feuille sans dimensions", () => {
    const { at, position } = mounted();
    expect(at(901, 200)).toBeNull();
    expect(at(10, 39)).toBeNull();
    expect(at(NaN, 200)).toBeNull();
    expect(at(100, 200, AbortSignal.abort())).toBeNull();
    const corner = at(900, 540)!;
    expect(corner.metadata).toMatchObject({ x: 100, y: 100 });
    expect(corner.rect.x + corner.rect.width).toBeLessThanOrEqual(900);
    expect(corner.rect.y + corner.rect.height).toBeLessThanOrEqual(540);
    position.mockReturnValue(new DOMRect(0, 0, 0, 200));
    expect(at(0, 40)).toBeNull();
  });

  it.each(["circle", "diamond", "rectangle"] as const)("vise le repère %s sans transmettre son texte", kind => {
    const { at, render, show, publish, api } = mounted();
    const box = { x0: 0.3, x1: 0.5, y0: 0.2, y1: 0.6 };
    publish({ page: 2, repere: "visite", mark: { kind, box, label: "Texte privé" } });
    const target = at(310, 245)!;
    expect(target.metadata).toEqual({ page: 2, repere: "visite", x: 40, y: 40 });
    expect(target.rect).toMatchObject({ x: 200, y: 140, width: 200 });
    expect(target.rect.height).toBeCloseTo(200);
    expect(at(300, 240)!.id).toBe(target.id);
    expect(at(201, 141)!.id === target.id).toBe(kind === "rectangle");
    expect(JSON.stringify(target)).not.toContain("privé");
    render(null, target.id);
    expect(show).toHaveBeenLastCalledWith({ id: target.id, kind, page: 2, repere: "visite", selected: true, x: 40, y: 40 });
    publish({ page: 2, repere: "visite", mark: null });
    api.invalidate();
    expect(show).toHaveBeenLastCalledWith(null);
  });

  it("préfère la sélection au survol et l’oublie quand la feuille change, même sur la même page", () => {
    const { at, render, show, publish, api } = mounted();
    const first = at(20, 200)!.id;
    const second = at(90, 100)!.id;
    render(first, null);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ id: first, selected: false }));
    render(second, first);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ id: first, selected: true }));
    for (let i = 0; i < 250; i++) render(at(50 + i, 50)!.id, first);
    expect(show).toHaveBeenCalledTimes(2);
    publish({ page: 2, repere: "autre", mark: null });
    api.invalidate();
    expect(show).toHaveBeenLastCalledWith(null);
    const next = at(20, 200)!.id;
    expect(next).not.toBe(first);
    render(null, first);
    expect(show).toHaveBeenLastCalledWith(null);
    render(null, next);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ id: next, selected: true }));
    render(null, null);
    expect(show).toHaveBeenLastCalledWith(null);
    publish(null);
    expect(at(20, 200)).toBeNull();
  });

  it("rouvre une sélection après un autre point et 60 survols, sans nouveau hitTest", () => {
    const { at, render, show, api, position } = mounted();
    const a = at(213.8, 243.55)!.id;
    const b = at(570, 170)!.id;
    render(null, a);
    render(null, b);
    for (let i = 0; i < 60; i++) render(at(50 + i, 50)!.id, b);
    position.mockReturnValue(new DOMRect(-300, -100, 2000, 1000));
    api.invalidate();
    render(null, a);
    expect(show).toHaveBeenLastCalledWith({
      id: a, kind: "point", page: 2, repere: "visite", x: 31.38, y: 40.71, selected: true,
    });
  });

  it("rejette les identifiants non canoniques ou d’une autre visite", () => {
    const { at, render, show, api, publish } = mounted();
    const id = at(20, 200)!.id;
    const prefix = id.split("-point-")[0];
    for (const suffix of ["-1-2", "1--2", "10001-0", "0-10001", "01-2", "1-02", "1e2-7", "1-7.5", "1-7-", "0-1\n"]) {
      render(null, `${prefix}-point-${suffix}`);
    }
    render(null, "autre-point-1200-3200");
    render(null, `${prefix}-circle-0-0-10000-10000`);
    expect(show).not.toHaveBeenCalled();
    const corner = at(-100, 540)!.id;
    render(null, corner);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ x: 0, y: 100, selected: true }));
    publish({ page: 3, repere: "autre", mark: null });
    api.invalidate();
    publish({ page: 2, repere: "visite", mark: null });
    api.invalidate();
    render(null, corner);
    expect(show).toHaveBeenLastCalledWith(null);
  });

  it("rouvre seulement la forme toujours présente et refuse un repère effacé puis recréé au même endroit", () => {
    const { at, render, show, api, publish } = mounted();
    const mark = { kind: "circle" as const, label: "WC", box: { x0: 0.3, x1: 0.5, y0: 0.2, y1: 0.6 } };
    publish({ page: 2, repere: "visite", mark });
    const first = at(300, 240)!.id;
    render(null, first);
    render(null, at(600, 400)!.id);
    for (let i = 0; i < 60; i++) at(50 + i, 50);
    render(null, first);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ id: first, x: 40, y: 40, selected: true }));
    publish({ page: 2, repere: "visite", mark: null });
    api.invalidate();
    publish({ page: 2, repere: "visite", mark: { ...mark } });
    render(null, first);
    expect(show).toHaveBeenLastCalledWith(null);
    expect(at(300, 240)!.id).not.toBe(first);
  });

  it("efface l’aperçu à la sortie du mode sans invalider la visite", () => {
    const { at, render, show, api, revoked } = mounted();
    const first = at(20, 200)!.id;
    render(null, first);
    api.clearSelection();
    api.clearSelection();
    expect(show).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenLastCalledWith(null);
    render(null, first);
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ id: first, selected: true }));
    api.dispose();
    api.clearSelection();
    expect(revoked).not.toHaveBeenCalled();
  });

  it("neutralise les anciens rappels après démontage même en cas de réutilisation de la toile", () => {
    const { api, at, render, show, attach, handle, registerSurface } = mounted();
    const id = at(123, 123)!.id;
    render(null, id);
    api.dispose();
    api.dispose();
    api.invalidate();
    expect(handle.dispose).toHaveBeenCalledOnce();
    expect(handle.invalidate).not.toHaveBeenCalled();
    expect(at(123, 123)).toBeNull();
    const next = attach()!;
    render(null, id);
    expect(show).toHaveBeenLastCalledWith(null);
    expect(registerSurface.mock.calls[1][0].hitTest({ clientX: 123, clientY: 123 })!.id).not.toBe(id);
    next.dispose();
  });

  it("libère l’aperçu si le navigateur révoque l’accès et neutralise les rappels tardifs", () => {
    const { handle, at, render, show, api, revoked } = mounted();
    const id = at(70, 80)!.id;
    render(null, id);
    handle.invalidate.mockImplementation(() => { throw new Error("Accès révoqué"); });
    handle.dispose.mockImplementation(() => { throw new Error("Surface retirée"); });
    api.invalidate();
    expect(handle.dispose).toHaveBeenCalledOnce();
    expect(revoked).toHaveBeenCalledOnce();
    expect(handle.dispose).toHaveBeenCalledBefore(revoked);
    expect(show).toHaveBeenLastCalledWith(null);
    expect(at(70, 80)).toBeNull();
    render(null, id);
    expect(show).toHaveBeenCalledTimes(2);
  });

  it("oublie les survols anciens et ne confond jamais un ancien numéro de page avec le nouveau", () => {
    const { at, render, show, publish, api } = mounted();
    const id = at(5, 50)!.id;
    for (let i = 0; i < 80; i++) at(50 + i, 50);
    render(id, null);
    expect(show).not.toHaveBeenCalled();
    const recent = at(5, 50)!.id;
    expect(recent).toBe(id);
    render(null, id);
    publish({ page: 3, repere: "visite", mark: null });
    api.invalidate();
    expect(show).toHaveBeenLastCalledWith(null);
    expect(at(5, 50)!.id).not.toBe(id);
  });

  it("ignore les hôtes isolés, déconnectés et sans API ou avec une API refusée", () => {
    const { element, attach, registerSurface } = browser();
    const shadow = document.createElement("div").attachShadow({ mode: "open" });
    document.body.append(shadow.host);
    shadow.append(element);
    expect(attach()).toBeNull();
    element.remove();
    expect(attach()).toBeNull();
    const frame = document.createElement("iframe");
    document.body.append(frame);
    frame.contentDocument!.body.append(element);
    expect(attach()).toBeNull();
    document.body.append(element);
    vi.stubGlobal("isSecureContext", false);
    expect(attach()).toBeNull();
    expect(registerSurface).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    registerSurface.mockImplementation(() => { throw new Error("Désactivé"); });
    expect(attach()).toBeNull();
    Reflect.deleteProperty(document, "oai");
    expect(attach()).toBeNull();
  });
});
