import type { SpreadsheetEditorElement } from "@/hooks/useSpreadsheetNavigation";

export function isEditorElement(value: unknown): value is SpreadsheetEditorElement {
  return (
    value instanceof HTMLInputElement ||
    value instanceof HTMLSelectElement ||
    value instanceof HTMLTextAreaElement
  );
}

export function isTextEditor(
  editor: SpreadsheetEditorElement
): editor is HTMLInputElement | HTMLTextAreaElement {
  return editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement;
}

export function writeEditorValue(editor: SpreadsheetEditorElement, value: string) {
  if (editor.value === value) return;

  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), "value");
  descriptor?.set?.call(editor, value);
  if (!descriptor?.set) {
    editor.value = value;
  }

  const eventName = editor instanceof HTMLSelectElement ? "change" : "input";
  editor.dispatchEvent(new Event(eventName, { bubbles: true }));
}

export function selectEditorText(editor: SpreadsheetEditorElement) {
  if (!isTextEditor(editor)) return;
  try {
    editor.select();
  } catch {
    // Some input types (e.g. number) do not support text selection.
  }
}

export function setEditorCursorToEnd(editor: SpreadsheetEditorElement) {
  if (!isTextEditor(editor)) return;
  try {
    const position = editor.value.length;
    editor.setSelectionRange(position, position);
  } catch {
    // Some input types (e.g. number) do not expose caret positioning.
  }
}
