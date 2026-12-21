import { useMemo, useRef, useState } from "react";
import { previewDce, saveDceMarks, type ReadingMarks } from "@/lib/affaires/dce-client";
import { sources, type WorkFolder } from "@/lib/affaires/dce-workspace";
import type { ReadingChoices } from "./dce-principales";

export type ReadingControl = ReturnType<typeof useDceReading>;
type Change = "pin" | "dismiss" | "read" | "unread" | "favorite" | "unfavorite";

function updateGroup(group: number[], index: number, add: boolean) {
  const values = new Set(group);
  if (add) values.add(index);
  else values.delete(index);
  return [...values].sort((a, b) => a - b);
}

export function useDceReading(project: string, dossier: WorkFolder, onBusy?: (busy: boolean) => void) {
  const [parts, setParts] = useState(() => {
    let start = 0;
    return sources(dossier).map(({ id, files, marks }) => {
      const part = { id, start, marks };
      start += files.length;
      return part;
    });
  });
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [failed, setFailed] = useState<string>();
  const [changedAccount, setChangedAccount] = useState(false);
  const [last, setLast] = useState<{ id: string; index: number; action: Change; before: ReadingMarks }>();
  const errorId = failed ?? parts.find(p => !p.marks)?.id;
  const choices = useMemo(() => {
    const result: ReadingChoices = { pinned: new Set(), dismissed: new Set(), read: new Set(), favorites: new Set() };
    for (const { start, marks } of parts) {
      if (!marks) continue;
      for (const i of marks.favorites ?? marks.pinned) result.favorites.add(start + i);
      for (const key of ["pinned", "dismissed", "read"] as const)
        for (const i of marks[key]) result[key].add(start + i);
    }
    return result;
  }, [parts]);

  async function run(id: string, action: () => Promise<ReadingMarks>) {
    if (writing.current) return;
    writing.current = true;
    setLast(undefined);
    setBusy(true);
    onBusy?.(true);
    try {
      const marks = await action();
      setParts(current => current.map(part => part.id === id ? { ...part, marks } : part));
      setFailed(undefined);
    } catch {
      setFailed(id);
    } finally {
      writing.current = false;
      setBusy(false);
      onBusy?.(false);
    }
  }
  function reload() {
    if (!errorId) return;
    return run(errorId, async () => {
      const { marks } = await previewDce<{ marks?: ReadingMarks | null }>(project, { preview: "open", id: errorId });
      const previous = parts.find(p => p.id === errorId)?.marks;
      if (previous && marks && marks.reader !== previous.reader) {
        setChangedAccount(true);
        throw new Error();
      }
      if (!marks) throw new Error();
      return marks;
    });
  }
  function change(index: number, action: Change) {
    const part = parts.findLast(p => p.start <= index);
    if (!part?.marks || errorId) return;
    const i = index - part.start;
    const marks = part.marks;
    const next = { ...marks };
    const favorites = marks.favorites ?? marks.pinned;
    if (action === "favorite" || action === "unfavorite") {
      next.favorites = updateGroup(favorites, i, action === "favorite");
    } else if (action === "read" || action === "unread") {
      next.read = updateGroup(marks.read, i, action === "read");
    } else {
      next.favorites = favorites;
      next.pinned = updateGroup(marks.pinned, i, action === "pin");
      next.dismissed = updateGroup(marks.dismissed, i, action === "dismiss");
    }
    return run(part.id, async () => {
      const revision = await saveDceMarks(project, part.id, next);
      if (action !== "read" && action !== "unread") setLast({ id: part.id, index, action, before: marks });
      return { ...next, revision };
    });
  }
  function undoStar() {
    if (!last || errorId) return;
    const previous = { ...last.before, revision: last.before.revision + 1 };
    return run(last.id, async () => ({ ...previous, revision: await saveDceMarks(project, last.id, previous) }));
  }
  return { choices, busy, change, reload, error: !!errorId, changedAccount, lastIndex: last?.index, lastAction: last?.action, undoStar };
}
