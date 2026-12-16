export type PlanAnnotationChoice = {
  targetId: string;
  forme: "entourer" | "encadrer" | "losange";
  taille: number;
};

const defaultSize = 6;
const minSize = 1;
const maxSize = 30;
const change = "oaiannotationcontrolchange";

// These settings describe an extra preview drawn for the annotation. They never edit the sheet's own marks.
function options(element: HTMLElement) {
  return {
    targets: element,
    controlsMode: "replace",
    controlsHeading: "Repère sur le plan",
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
        type: "range", callback: "planTaille", label: "Taille du repère (% du petit côté de la feuille)",
        min: minSize, max: maxSize, step: 1, currentValue: defaultSize,
      },
    ],
  };
}

type Registration = { dispose(): void };
type AnnotationDocument = Document & {
  oai?: { annotation?: { registerControls?: (config: ReturnType<typeof options>) => Registration } };
};
type Detail = {
  action?: unknown;
  callback?: unknown;
  value?: unknown;
  virtualTarget?: { surfaceId?: unknown; targetId?: unknown };
};

function validSurfaceId(value: unknown): value is string | number {
  return typeof value === "string" ? value.trim().length > 0 : typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function register(element: HTMLElement) {
  try {
    return (document as AnnotationDocument).oai?.annotation?.registerControls?.(options(element));
  } catch {
    return null;
  }
}

export function attachPlanAnnotationControls(element: HTMLElement, onPreview: (choice: PlanAnnotationChoice | null) => void) {
  if (typeof document === "undefined" || element.getRootNode() !== document ||
    window.top !== window || window.isSecureContext === false) return null;
  const registration = register(element);
  if (typeof registration?.dispose !== "function") return null;

  let disposed = false;
  let surfaceId: string | number | undefined;
  let selected: string | null = null;
  let forme: PlanAnnotationChoice["forme"] | null = null;
  let taille = defaultSize;

  function select(targetId: string | null) {
    if (disposed || targetId === selected) return;
    selected = targetId;
    taille = defaultSize;
    if (forme) {
      forme = null;
      onPreview(null);
    }
  }

  function update(event: Event) {
    if (disposed || !selected || event.target !== element || !(event instanceof CustomEvent)) return;
    const detail = event.detail as Detail | null;
    if (!detail?.virtualTarget) return;
    const { callback, value, action, virtualTarget: target } = detail;
    if (action !== "preview" && action !== "preview-original" && action !== "reset") return;
    // The host can receive late comparisons or resets for an earlier capture. Each pick ID is scoped to one mount.
    const { targetId, surfaceId: id } = target;
    if (targetId !== selected || !validSurfaceId(id) || (surfaceId !== undefined && id !== surfaceId)) return;

    // For comparison and reset the browser supplies the ordinary value of the individual control.
    if (callback === "planForme") {
      if (value !== "aucun" && value !== "entourer" && value !== "encadrer" && value !== "losange") return;
      surfaceId = id;
      const next = value === "aucun" ? null : value;
      if (next === forme) return;
      forme = next;
    } else if (callback === "planTaille") {
      if (typeof value !== "number" || !Number.isInteger(value) || value < minSize || value > maxSize) return;
      surfaceId = id;
      if (taille === value) return;
      taille = value;
      if (!forme) return;
    } else return;
    onPreview(forme ? { targetId, forme, taille } : null);
  }

  element.addEventListener(change, update);
  return {
    select,
    dispose() {
      if (disposed) return;
      element.removeEventListener(change, update);
      disposed = true;
      // The integration may have been disabled while the plan was open.
      try { registration.dispose(); } catch { /* The host may have revoked the API. */ }
      if (forme) onPreview(null);
    },
  };
}
