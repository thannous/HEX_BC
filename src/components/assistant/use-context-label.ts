"use client";

import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import {
  assistantContextLabels, assistantLabelContext, assistantPageSelection, type AssistantContextLevel,
} from "@/lib/assistant/context-label";
import type { AssistantPage } from "@/lib/assistant/page-context";
import type { AssistantSessionContext } from "@/lib/assistant/session-context";

import type { EstimateSelection } from "./dock-context";

/**
 * The label of the next message: the most precise of the page's labels the member has not removed. A removal names the
 * level removed, so a label that arrives later below it (« Affaire », once an estimate's affaire is read) does not bring
 * the removed one back; it holds until the page or its selection changes. The last label removed can be put back.
 * After either gesture the focus stays in the field: on the label's button, else in the message field.
 */
export function useContextLabel({ context, page, pathname, selection: pageSelection, projectId, inputRef }: {
  context: AssistantSessionContext; page: AssistantPage | undefined; pathname: string;
  selection: EstimateSelection | null | undefined;
  projectId: string | null | undefined;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const selection = assistantPageSelection(context, page, pageSelection);
  const labels = assistantContextLabels({ context, page, selection, projectId });
  const key = JSON.stringify([pathname, selection?.lineId ?? null]);
  const [removal, setRemoval] = useState<{ key: string; removed: AssistantContextLevel[] }>({ key, removed: [] });
  const removed = removal.key === key ? removal.removed : [];
  const label = labels.find(({ level }) => !removed.includes(level)) ?? null;
  const restorable = removed.toReversed().map((level) => labels.find((offered) => offered.level === level)).find(Boolean) ?? null;
  const labelButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    (labelButton.current ?? inputRef.current)?.focus({ preventScroll: true });
  }, [removal, inputRef]);
  const level = label?.level ?? null;
  return {
    selection, label, level, restorable, labelButton,
    /** What the server receives for the label shown. */
    context: assistantLabelContext(level, context, projectId),
    remove() {
      if (!label) return;
      refocus.current = true;
      setRemoval({ key, removed: [...removed, label.level] });
    },
    restore() {
      if (!restorable) return;
      refocus.current = true;
      setRemoval({ key, removed: removed.filter((level) => level !== restorable.level) });
    },
  };
}
