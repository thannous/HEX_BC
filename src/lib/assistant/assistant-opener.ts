/**
 * The one function that opens the assistant's chatbox, published by the dock
 * while it can open on the current page. The quick search reads it to offer
 * « Ouvrir l’assistant »; the dock's shortcut and button call the same function.
 */
let opener: (() => void) | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function registerAssistantOpener(open: () => void) {
  opener = open;
  emit();
  return () => {
    if (opener !== open) return;
    opener = null;
    emit();
  };
}

export function subscribeAssistantOpener(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getAssistantOpener() {
  return opener;
}
