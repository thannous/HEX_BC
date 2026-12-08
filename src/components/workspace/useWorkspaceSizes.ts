"use client";

import * as React from "react";

/**
 * The sizes a member gives a Workspace's windows (the width of their column, the height of one window), kept in this
 * browser so he finds them again. A size is a whole number of pixels; a missing, unreadable or absurd value reads as
 * no size (the frame's default). A browser that refuses to save (blocked storage, full quota) keeps the size for the
 * page's life.
 */
const STORAGE_PREFIX = "workspace-size:";
const STORAGE_EVENT = "workspace-size-storage";
// The largest size worth keeping: past it, a stored value is a mistake, not a choice.
const LARGEST = 100_000;
// Sizes the browser would not save, by key: they hold until the page reloads.
const unsaved = new Map<string, number | null>();

function parse(raw: string | null): number | null {
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 && value < LARGEST ? Math.round(value) : null;
}

function readSize(key: string): number | null {
  if (unsaved.has(key)) return unsaved.get(key) ?? null;
  try {
    return parse(window.localStorage.getItem(STORAGE_PREFIX + key));
  } catch {
    return null;
  }
}

function writeSize(key: string, value: number | null) {
  try {
    if (value === null) window.localStorage.removeItem(STORAGE_PREFIX + key);
    else window.localStorage.setItem(STORAGE_PREFIX + key, String(Math.round(value)));
    unsaved.delete(key);
  } catch {
    unsaved.set(key, value === null ? null : Math.round(value));
  }
  window.dispatchEvent(new Event(STORAGE_EVENT));
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(STORAGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(STORAGE_EVENT, onChange);
  };
}

const serverNone = () => null;

/** A size the member chose (null: the default) and its setter (a new size, or null to go back to the default). */
export type WorkspaceStoredSize = [value: number | null, set: (value: number | null) => void];

/**
 * The size kept under `key` in this browser, or, without a key, for this component's life. The server's page and the
 * first render after it read no size, so hydration matches; the kept one applies right after.
 */
export function useWorkspaceStoredSize(key: string | null): WorkspaceStoredSize {
  const stored = React.useSyncExternalStore(subscribe, () => (key === null ? null : readSize(key)), serverNone);
  const [own, setOwn] = React.useState<number | null>(null);
  const set = React.useCallback((value: number | null) => {
    if (key === null) setOwn(value);
    else writeSize(key, value);
  }, [key]);
  return [key === null ? own : stored, set];
}
