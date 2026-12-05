/** Where a toolbar panel starts on the screen, in pixels: its height is capped from there (TOOLBAR_PANEL_ROOM_CLASS). */
export const TOOLBAR_PANEL_TOP_PROPERTY = "--toolbar-panel-top";

/**
 * The room a toolbar panel has below its trigger: from where it starts to the screen's foot, less the shell's bottom
 * band (the status bar, which stays over the page) and a gap. A cap guessed from the viewport alone ran the panel's
 * last action under the band once the shell's bars grew.
 */
export const TOOLBAR_PANEL_ROOM_CLASS =
  "max-h-[min(620px,calc(100dvh_-_var(--toolbar-panel-top,120px)_-_var(--shell-bottom-offset,0px)_-_var(--space-2)))]";

/**
 * Keep a right-aligned panel on screen when the ribbon wraps its trigger onto a new row, and tell it where it starts so
 * that it never runs under the shell's bottom band (the page may have scrolled since the trigger was pressed).
 */
export function positionToolbarPanel(panel: HTMLDivElement | null) {
  const anchor = panel?.parentElement;
  if (!panel || !anchor) return;
  const place = () => {
    const right = anchor.getBoundingClientRect().right;
    const box = panel.getBoundingClientRect();
    const left = Math.max(0, Math.min(right - box.width, document.documentElement.clientWidth - box.width));
    panel.style.right = `${right - box.width - left}px`;
    panel.style.setProperty(TOOLBAR_PANEL_TOP_PROPERTY, `${Math.round(Math.max(0, box.top))}px`);
  };
  place();
  const observer = new ResizeObserver(place);
  observer.observe(panel);
  if (anchor.parentElement) observer.observe(anchor.parentElement);
  window.addEventListener("resize", place);
  window.addEventListener("scroll", place, { passive: true });
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", place);
    window.removeEventListener("scroll", place);
  };
}
