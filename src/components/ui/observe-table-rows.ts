/**
 * Estimate the space taken by wrapped rows without measuring the off-screen
 * groups. The first three groups keep their natural size. A single unusually
 * tall group should not stretch the entire scrollbar.
 */
export function observeTableRows(anchor: HTMLTableElement | HTMLTableSectionElement | null) {
  const table = anchor?.closest("table");
  if (!table || typeof ResizeObserver === "undefined") return;
  const heights = new Map<HTMLTableSectionElement, number>();
  let frame: number | undefined;
  const observer = new ResizeObserver((entries) => {
    for (const { target, borderBoxSize } of entries) {
      const group = target as HTMLTableSectionElement;
      const height = borderBoxSize[0]?.blockSize;
      if (height && group.rows.length) heights.set(group, height / group.rows.length);
    }
    if (heights.size !== 3) return;
    const median = Array.from(heights.values()).sort((a, b) => a - b)[1];
    // Writing the height inside the observer can trigger another layout in WebKit.
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = undefined;
      table.style.setProperty("--observed-row-size", `${median}px`);
    });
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
    if (frame !== undefined) cancelAnimationFrame(frame);
    table.style.removeProperty("--observed-row-size");
  };
}
