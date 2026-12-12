import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import type { annotationClient } from "./client";
import { annotation, annotationLimitMessage, type Annotation, type AnnotationView } from "./contracts";

type Client = ReturnType<typeof annotationClient>;
type Status = "loading" | "ready" | "saving" | "unavailable" | "unsaved" | "conflict";
type Snapshot = {
  status: Status;
  marks: Annotation[];
  editable: boolean;
  canUndo: boolean;
  canRedo: boolean;
  message: string | null;
};

const initial: Snapshot = { status: "loading", marks: [], editable: false, canUndo: false, canRedo: false, message: null };

// The API and local constructors may return identical objects with different key order.
export function sameAnnotation(left?: Annotation, right?: Annotation) {
  if (left === right) return true;
  return !!left && !!right && JSON.stringify(annotation.parse(left)) === JSON.stringify(annotation.parse(right));
}

// Preserve unrelated edits in another tab. If both changed the same object, keep
// the remote object and offer to save the local change as a distinct copy.
export function reconcileAnnotations(base: Annotation[], local: Annotation[], remote: Annotation[]) {
  const before = new Map(base.map((mark) => [mark.id, mark]));
  const here = new Map(local.map((mark) => [mark.id, mark]));
  const merged = new Map(remote.map((mark) => [mark.id, mark]));
  let conflict = false;
  for (const id of new Set([...before.keys(), ...here.keys()])) {
    const old = before.get(id), change = here.get(id), there = merged.get(id);
    if (sameAnnotation(old, change) || sameAnnotation(change, there)) continue;
    if (sameAnnotation(old, there)) {
      if (change) merged.set(id, change);
      else merged.delete(id);
    } else {
      conflict = true;
      if (change) {
        const copy = { ...change, id: crypto.randomUUID() };
        merged.set(copy.id, copy);
      }
    }
  }
  return { conflict, marks: [...merged.values()] };
}

/** One per sheet. Only complete gestures enter history. A burst of strokes
 * made during a request is saved as one snapshot under its returned revision. */
export function createAnnotationEditor(client: Client) {
  let snapshot = initial;
  let saved: AnnotationView | null = null;
  // Keep the exact request until acknowledged: the server may have committed it
  // even when a network error arrived after the user had already undone it.
  let uncertain: Annotation[] | null = null;
  let reading = false;
  let writing = false;
  const undo: Annotation[][] = [];
  const redo: Annotation[][] = [];
  const listeners = new Set<() => void>();
  const notify = (changes: Partial<Snapshot>) => {
    snapshot = { ...snapshot, ...changes, canUndo: undo.length > 0, canRedo: redo.length > 0 };
    for (const listener of listeners) listener();
  };
  const unsaved = () => saved !== null && (writing || uncertain !== null || snapshot.marks !== saved.marks);
  const guard = (event: BeforeUnloadEvent) => {
    if (unsaved()) event.preventDefault();
  };
  function watch() {
    if (typeof window === "undefined") return;
    if (unsaved() && (listeners.size || writing)) window.addEventListener("beforeunload", guard);
    else window.removeEventListener("beforeunload", guard);
  }
  async function load() {
    if (reading || unsaved()) return;
    reading = true;
    notify({ status: "loading", message: null, editable: false, marks: [] });
    try {
      saved = await client.read();
      undo.length = redo.length = 0;
      notify({ status: "ready", marks: saved.marks, editable: saved.editable });
    } catch {
      saved = null;
      notify({ status: "unavailable", message: "Annotations indisponibles. Vérifiez votre accès au plan." });
    } finally {
      reading = false;
    }
  }

  async function reconcile(keepBoth: boolean) {
    const remote = await client.read();
    if (!saved || saved.viewer !== remote.viewer || !remote.editable) throw new Error("Accès modifié.");
    const result = reconcileAnnotations(saved.marks, snapshot.marks, remote.marks);
    const limit = annotationLimitMessage(result.marks);
    if (limit || (result.conflict && !keepBoth)) {
      notify({ status: "conflict", message: limit ?? "Même annotation modifiée ailleurs. Conservez les deux versions ou rechargez le calque enregistré." });
      return false;
    }
    saved = remote;
    // History based on the old revision must never undo a different tab's work.
    undo.length = redo.length = 0;
    notify({ marks: result.marks, message: null });
    return true;
  }
  async function save(keepBoth = false) {
    if (!saved || writing || !saved.editable) return;
    writing = true;
    watch();
    notify({ status: "saving", message: null });
    try {
      if (keepBoth && !await reconcile(true)) return;
      let rebased = false;
      while (uncertain || saved.marks !== snapshot.marks) {
        const marks: Annotation[] = uncertain ?? snapshot.marks;
        uncertain = marks;
        try {
          const { revision } = await client.save({ marks, revision: saved.revision, viewer: saved.viewer });
          uncertain = null;
          saved = { ...saved, revision, marks };
          rebased = false;
        } catch (error) {
          if (rebased || !isTakeoffApiError(error) || error.code !== "ANNOTATIONS_STALE") throw error;
          uncertain = null;
          if (!await reconcile(false)) return;
          rebased = true;
        }
      }
      notify({ status: "ready" });
    } catch (error) {
      const forbidden = isTakeoffApiError(error) && [401, 403, 404].includes(error.status);
      notify({ status: "unsaved", message: forbidden ? "Accès au plan perdu. Modifications non enregistrées."
        : "Modifications non enregistrées. Réessayez avant de quitter." });
    } finally {
      writing = false;
      watch();
    }
  }
  function apply(marks: Annotation[]) {
    notify({ marks, message: null });
    if (snapshot.status !== "conflict") void save();
  }
  function change(marks: Annotation[], notice?: string) {
    if (!snapshot.editable || snapshot.status === "conflict") return false;
    const message = annotationLimitMessage(marks);
    if (message) {
      notify({ message });
      return false;
    }
    undo.push(snapshot.marks);
    if (undo.length > 60) undo.shift();
    redo.length = 0;
    apply(marks);
    if (notice) notify({ message: notice });
    return true;
  }
  function travel(from: Annotation[][], to: Annotation[][]) {
    if (!snapshot.editable || snapshot.status === "conflict") return;
    const marks = from.pop();
    if (!marks) return;
    to.push(snapshot.marks);
    apply(marks);
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      watch();
      if (snapshot === initial) void load();
      return () => { listeners.delete(listener); watch(); };
    },
    getSnapshot: () => snapshot,
    unsaved,
    retry: () => saved ? save(snapshot.status === "conflict") : load(),
    discard: () => {
      if (writing || !saved) return;
      uncertain = null;
      notify({ marks: saved.marks });
      watch();
      void load();
    },
    change,
    undo: () => travel(undo, redo),
    redo: () => travel(redo, undo),
  };
}
export type AnnotationEditor = ReturnType<typeof createAnnotationEditor>;
