/**
 * Puts the focus back where the member left from, once a change of route has settled: DashboardShell first moves the
 * focus to its main landmark (one frame), so `restore` runs a frame later, told whether the focus still sits on the
 * page itself (the body) or on what `landing` matches, which the member has not moved since. Returns the effect's
 * cleanup: the frames not run yet are cancelled.
 */
export function afterRouteFocus(landing: string, restore: (focusOnLanding: boolean) => void): () => void {
  let second: number | undefined;
  const first = window.requestAnimationFrame(() => {
    second = window.requestAnimationFrame(() => {
      const active = document.activeElement;
      restore(active === document.body || Boolean(active?.matches(landing)));
    });
  });
  return () => {
    window.cancelAnimationFrame(first);
    if (second !== undefined) window.cancelAnimationFrame(second);
  };
}
