"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import type { HandMeasuresTarget } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { annotationClient } from "@/lib/takeoff/plan-annotations/client";
import type { Annotation, AnnotationColor } from "@/lib/takeoff/plan-annotations/contracts";
import { createAnnotationEditor, sameAnnotation, type AnnotationEditor } from "@/lib/takeoff/plan-annotations/editor";
import { annotationSize, layerOf, moveAnnotation, type AnnotationLayer, type AnnotationTool, type Lettering } from "@/lib/takeoff/plan-annotations/geometry";

const nothing = () => null;
const inactive = () => () => {};
const visible = { writing: true, drawings: true, labels: true };

function useAnnotationState(projectId: string, plan: HandMeasuresTarget["plan"] | null, page: number, canReview: boolean) {
  // The host is scoped to the viewer and affaire. Only retain an inactive page
  // while a save is pending or needs a retry, never in browser storage.
  const [pending] = useState(() => new Map<string, { editor: AnnotationEditor; page: number; stop: () => void }>());
  const [backgroundIssues, setIssues] = useState<number[]>([]);
  const logical = plan?.logicalId, file = plan?.planFileId, digest = plan?.contentSha256, generation = plan?.generation;
  const key = JSON.stringify([projectId, logical, file, digest, generation, page]);
  const editor = useMemo(() => {
    if (!logical || !file || !digest) return null;
    return pending.get(key)?.editor ?? createAnnotationEditor(annotationClient(projectId,
      { plan: logical, file, digest, ...(generation && { generation }), page }));
  }, [pending, key, projectId, logical, file, digest, generation, page]);
  useEffect(() => {
    const refresh = () => setIssues([...pending.values()].filter(entry =>
      entry.editor.getSnapshot().status !== "saving").map(entry => entry.page));
    pending.get(key)?.stop();
    pending.delete(key);
    refresh();
    return () => {
      if (!editor?.unsaved()) return;
      const stop = editor.subscribe(() => {
        if (editor.getSnapshot().status === "ready") {
          pending.delete(key);
          stop();
        }
        refresh();
      });
      pending.set(key, { editor, page, stop });
    };
  }, [editor, key, page, pending]);
  useEffect(() => () => {
    for (const entry of pending.values()) entry.stop();
    pending.clear();
  }, [pending]);
  const state = useSyncExternalStore(editor?.subscribe ?? inactive, editor?.getSnapshot ?? nothing, nothing);
  const [open, setOpen] = useState(false);
  const [tool, setTool] = useState<AnnotationTool>("ink");
  const [color, setColor] = useState<AnnotationColor>("red");
  const [weight, setWeight] = useState(1);
  const [background, setBackground] = useState(true);
  const [layers, setLayers] = useState(visible);
  const [selection, select] = useState<string | null>(null);
  const [draft, setDraft] = useState<Lettering | null>(null);
  useLayoutEffect(() => {
    select(null);
    setDraft(null);
    if (!editor) setOpen(false);
  }, [editor]);
  const marks = useMemo(() => state?.marks.filter(mark => layers[layerOf(mark.kind)]) ?? [], [state?.marks, layers]);
  const selected = marks.find(mark => mark.id === selection) ?? null;
  const editable = canReview && Boolean(state?.editable && state.status !== "conflict");
  const active = Boolean(editor && open && editable);
  const close = () => { setOpen(false); select(null); setDraft(null); };
  function choose(kind: AnnotationTool) {
    setTool(kind);
    select(null);
    setDraft(null);
    if (kind !== "select" && kind !== "erase") setLayers(current => ({ ...current, [layerOf(kind)]: true }));
  }
  function toggleLayer(layer: AnnotationLayer) {
    setLayers(current => ({ ...current, [layer]: !current[layer] }));
    if (tool !== "select" && tool !== "erase" && layerOf(tool) === layer) choose("select");
    if (selected && layerOf(selected.kind) === layer) select(null);
  }
  function put(mark: Annotation, original = marks.find(other => other.id === mark.id)) {
    if (!editable || !editor) return false;
    const all = editor.getSnapshot().marks;
    const existing = all.find(other => other.id === mark.id);
    // A previous save may have loaded a different revision during this drag or text edit.
    if (!sameAnnotation(existing, original)) {
      return editor.change([...all, { ...mark, id: crypto.randomUUID() }], "Annotation modifiée ailleurs. Votre version a été ajoutée en copie.");
    }
    return editor.change(existing ? all.map(other => other.id === mark.id ? mark : other) : [...all, mark]);
  }
  function remove(ids: Set<string>, original = marks) {
    if (!editable || !editor || !ids.size) return;
    const current = editor.getSnapshot().marks;
    const originals = new Map(original.map(mark => [mark.id, mark]));
    const kept = current.filter(mark => !ids.has(mark.id) || !sameAnnotation(mark, originals.get(mark.id)));
    if (kept.length !== current.length) editor.change(kept);
    select(null);
  }
  function finish(mark: Lettering) {
    if (mark.text.trim() && !put({ ...mark, text: mark.text.trim() }, draft?.text ? draft : undefined)) return false;
    setDraft(null);
    if (mark.text.trim()) { setTool("select"); select(mark.id); }
    return true;
  }
  function duplicate(scale: number) {
    if (!selected) return;
    const copy = moveAnnotation(selected, 18 / scale, 18 / scale);
    const id = crypto.randomUUID();
    if (put({ ...copy, id, created: new Date().toISOString() })) select(id);
  }
  function resize(factor: number) {
    if (selected) put({ ...selected, size: annotationSize(selected.size * factor) });
  }
  return { key, page, editor, state, backgroundIssues, open, active, editable, setOpen, close, choose, tool, color, setColor, weight, setWeight,
    background, setBackground, layers, toggleLayer, showAll: () => setLayers(visible),
    toggleAll: () => { setLayers(marks.length ? { writing: false, drawings: false, labels: false } : visible); choose("select"); },
    marks, selected, select, draft, setDraft, finish, put, remove, duplicate, resize };
}

export type AnnotationState = ReturnType<typeof useAnnotationState>;
const Context = createContext<AnnotationState | null>(null);
export const useAnnotations = () => useContext(Context);

export function AnnotationScope({ projectId, plan, page, canReview, children }: {
  projectId: string; plan: HandMeasuresTarget["plan"] | null; page: number; canReview: boolean; children: ReactNode;
}) {
  const value = useAnnotationState(projectId, plan, page, canReview);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
