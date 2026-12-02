"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function isTextEditingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
    return true;
  }
  if (target instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(target.type.toLowerCase());
  }
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(
    target.closest(
      "[contenteditable=''],[contenteditable='true'],[contenteditable='plaintext-only']"
    )
  );
}

const CommandPalette = dynamic(
  () =>
    import("@/components/navigation/CommandPalette").then((m) => {
      function MountedCommandPalette({ onMounted }: { onMounted: () => void }) {
        useEffect(() => {
          onMounted();
        }, [onMounted]);
        return <m.CommandPalette />;
      }
      MountedCommandPalette.displayName = "MountedCommandPalette";
      return MountedCommandPalette;
    }),
  { ssr: false }
);

export function CommandPaletteLoader() {
  const [activated, setActivated] = useState(false);
  const pendingOpenRef = useRef(false);

  useEffect(() => {
    if (activated) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key?.toLowerCase() !== "k" || (!event.metaKey && !event.ctrlKey)) {
        return;
      }
      if (isTextEditingTarget(event.target)) return;
      event.preventDefault();
      pendingOpenRef.current = true;
      setActivated(true);
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [activated]);

  const handleMounted = useCallback(() => {
    if (!pendingOpenRef.current) return;
    pendingOpenRef.current = false;
    // Child CommandPalette effects run before parent effects, so its keydown
    // listener is already attached; replay Cmd/Ctrl+K once to open it immediately.
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })
    );
  }, []);

  if (!activated) return null;

  return <CommandPalette onMounted={handleMounted} />;
}
