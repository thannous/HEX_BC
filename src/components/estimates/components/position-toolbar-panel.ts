/** Keep a right-aligned panel on screen when the ribbon wraps its trigger onto a new row. */
export function positionToolbarPanel(panel: HTMLDivElement | null) {
  const anchor = panel?.parentElement;
  if (!panel || !anchor) return;
  const place = () => {
    const right = anchor.getBoundingClientRect().right;
    const width = panel.getBoundingClientRect().width;
    const left = Math.max(0, Math.min(right - width, document.documentElement.clientWidth - width));
    panel.style.right = `${right - width - left}px`;
  };
  place();
  const observer = new ResizeObserver(place);
  observer.observe(panel);
  if (anchor.parentElement) observer.observe(anchor.parentElement);
  window.addEventListener("resize", place);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", place);
  };
}
