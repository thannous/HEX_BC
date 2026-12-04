// A disabled grid has no selection. Remember the member's choice only for
// as long as DOM focus stays within the very same mounted cell.
export class GridLockedSelection {
  private cell: HTMLElement | null = null;
  private listeners: AbortController | null = null;

  cellId: string | null = null;

  remember(cellId: string, cell: HTMLElement | undefined) {
    if (!cell || !document.hasFocus() || !cell.contains(document.activeElement)) return;
    this.cellId = cellId;
    this.cell = cell;
    this.listeners = new AbortController();
    const options = { capture: true, signal: this.listeners.signal };
    const crossedBoundary = (event: FocusEvent) => {
      if (!(event.target instanceof Node) || !cell.contains(event.target) ||
          !(event.relatedTarget instanceof Node) || !cell.contains(event.relatedTarget)) {
        this.clear();
      }
    };
    // Capture native events even during a React commit. A fresh focus also
    // invalidates a silent blur (e.g. when a focused descendant was removed).
    window.addEventListener("blur", crossedBoundary, options);
    window.addEventListener("focus", crossedBoundary, options);
  }

  stillFocused(cell: HTMLElement | undefined) {
    return !!cell && cell === this.cell && document.hasFocus() && cell.contains(document.activeElement);
  }

  clear() {
    this.listeners?.abort();
    this.listeners = null;
    this.cellId = null;
    this.cell = null;
  }
}
