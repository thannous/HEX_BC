/**
 * Estimate the space taken by wrapped rows without measuring the off-screen
 * groups. The first three groups keep their natural size. A single unusually
 * tall group should not stretch the entire scrollbar.
 */
export function observeTableRows(anchor: HTMLTableElement | HTMLTableSectionElement | null) {
  const table = anchor?.closest("table");
  if (!table || typeof ResizeObserver === "undefined") return;
  const heights = new Map<HTMLTableSectionElement, number>();
  const first = table.tBodies[0];
  if (!first) return;
  let frame: number | undefined;
  let onReturn: IntersectionObserver | undefined;
  const schedule = () => {
    if (frame !== undefined || heights.size !== 3) return;
    // Writing the height inside the observer can trigger another layout in WebKit.
    frame = requestAnimationFrame(() => {
      frame = undefined;
      // Changing placeholders above a reader who just jumped to a later row
      // can move that row by thousands of pixels. Apply the latest estimate
      // when the first group comes back, without listening to every scroll.
      if (first.getBoundingClientRect().bottom < 0) {
        if (!onReturn && typeof IntersectionObserver !== "undefined") {
          onReturn = new IntersectionObserver((entries) => {
            if (entries.at(-1)?.isIntersecting) schedule();
          });
          onReturn.observe(first);
        }
        return;
      }
      onReturn?.disconnect();
      onReturn = undefined;
      const median = Array.from(heights.values()).sort((a, b) => a - b)[1];
      table.style.setProperty("--observed-row-size", `${median}px`);
    });
  };
  const observer = new ResizeObserver((entries) => {
    for (const { target, borderBoxSize } of entries) {
      const group = target as HTMLTableSectionElement;
      const height = borderBoxSize[0]?.blockSize;
      if (height && group.rows.length) heights.set(group, height / group.rows.length);
    }
    schedule();
  });
  let sampled = 0;
  for (const body of table.tBodies) {
    // Match the first three data groups in the stylesheet, even a one-row level.
    if (body.hasAttribute("data-group-heading")) continue;
    observer.observe(body, { box: "border-box" });
    if (++sampled === 3) break;
  }
  return () => {
    observer.disconnect();
    heights.clear();
    onReturn?.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
    table.style.removeProperty("--observed-row-size");
  };
}
