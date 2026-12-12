import { describe, expect, it, vi } from "vitest";

import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { annotationCommandSchema, annotationViewSchema, type Annotation, type AnnotationView } from "./contracts";
import { createAnnotationEditor, reconcileAnnotations } from "./editor";
import { finishAnnotation, moveAnnotation, newAnnotation } from "./geometry";

const viewer = crypto.randomUUID();
const ink = () => newAnnotation("ink", { x: 0.1, y: 0.2 }, "blue", 1, 2, false);
const view = (marks: Annotation[] = [], revision = 0): AnnotationView => ({ marks, revision, viewer, editable: true });
function start(initial = view()) {
  const read = vi.fn(async () => initial);
  const save = vi.fn(async ({ revision }: Pick<AnnotationView, "marks" | "revision" | "viewer">) => ({ revision: revision + 1 }));
  const editor = createAnnotationEditor({ read, save });
  editor.subscribe(() => {});
  return { editor, read, save };
}

describe("personal plan annotations", () => {
  it("only accepts annotations, bounded positions and text, never quantities or duplicate marks", () => {
    const sheet = { plan: crypto.randomUUID(), file: crypto.randomUUID(), page: 1, digest: "a".repeat(64) };
    const mark = ink();
    const valid = (...marks: unknown[]) => annotationCommandSchema.safeParse({ viewer, sheet, revision: 0, marks }).success;
    expect(valid(mark)).toBe(true);
    expect(valid({ ...mark, quantity: 3 })).toBe(false);
    expect(valid({ ...mark, kind: "length" })).toBe(false);
    expect(valid({ ...mark, points: [{ x: 1.1, y: 0.5 }] })).toBe(false);
    expect(valid(mark, mark)).toBe(false);
    const text = newAnnotation("text", { x: 0, y: 1 }, "black", 0, 1, true);
    expect(valid({ ...text, text: "DN54\nà confirmer" })).toBe(true);
    for (const invalid of [" ", "a".repeat(201), "\0", "\ud800"]) expect(valid({ ...text, text: invalid })).toBe(false);
  });

  it("simplifies a stroke at the drawing zoom and keeps its proportions against the sheet edge", () => {
    const mark = ink();
    if (mark.kind !== "ink") throw new Error();
    expect(mark.size).toBe(1.25);
    mark.points.push({ x: 0.3, y: 0.2 }, { x: 0.6, y: 0.2 });
    const trace = finishAnnotation(mark, { width: 1000, height: 800 })!;
    expect(moveAnnotation(trace, 1, -1)).toMatchObject({ points: [{ x: 0.5, y: 0 }, { x: 1, y: 0 }] });
    expect(finishAnnotation(newAnnotation("box", mark.points[0], "blue", 1, 1, false), { width: 10, height: 10 })).toBeNull();
  });

  it("keeps all quick pen strokes, only one save at a time, and undoes a single gesture", async () => {
    const { editor, save } = start();
    await Promise.resolve();
    const gate = Promise.withResolvers<{ revision: number }>();
    save.mockReturnValueOnce(gate.promise);
    const a = ink(), b = ink(), c = ink();
    editor.change([a]);
    editor.change([a, b]);
    editor.change([a, b, c]);
    expect(save).toHaveBeenCalledTimes(1);
    gate.resolve({ revision: 1 });
    await vi.waitFor(() => expect(editor.unsaved()).toBe(false));
    expect(save).toHaveBeenLastCalledWith({ revision: 1, viewer, marks: [a, b, c] });
    editor.undo();
    expect(editor.getSnapshot().marks).toEqual([a, b]);
    editor.redo();
    expect(editor.getSnapshot().marks).toEqual([a, b, c]);
  });

  it("replays a lost acknowledgement before persisting a subsequent undo", async () => {
    const { editor, save } = start();
    await Promise.resolve();
    const a = ink();
    save.mockRejectedValueOnce(new Error());
    editor.change([a]);
    editor.undo();
    await vi.waitFor(() => expect(editor.getSnapshot().status).toBe("unsaved"));
    expect(editor.unsaved()).toBe(true);
    await editor.retry();
    expect(save.mock.calls.map(([args]) => args.marks)).toEqual([[a], [a], []]);
    expect(editor.unsaved()).toBe(false);
  });

  it("rebases independent edits after an API round trip without manufacturing duplicates from key order", () => {
    const a = ink(), b = ink();
    const remote = annotationViewSchema.parse(view([a, b])).marks;
    const moved = moveAnnotation(a, 0.1, 0.1);
    expect(reconcileAnnotations([a], [moved], remote)).toEqual({ conflict: false, marks: [moved, b] });
  });

  it("requires a decision before copying a conflicting annotation and cannot undo remote changes", async () => {
    const a = ink(), b = ink();
    const { editor, save, read } = start(view([a], 1));
    await Promise.resolve();
    save.mockRejectedValueOnce(new TakeoffApiError("stale", 409, null, "ANNOTATIONS_STALE"));
    const remote = moveAnnotation(a, 0.1, 0);
    read.mockResolvedValue(view([remote, b], 2));
    editor.change([{ ...a, color: "red" }]);
    await vi.waitFor(() => expect(editor.getSnapshot().status).toBe("conflict"));
    expect(save).toHaveBeenCalledTimes(1);
    await editor.retry();
    expect(save.mock.calls[1][0]).toMatchObject({ revision: 2, marks: [remote, b, { color: "red", id: expect.not.stringMatching(a.id) }] });
    expect(editor.getSnapshot().canUndo).toBe(false);
  });
});
