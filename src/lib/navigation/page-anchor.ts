/** Next uses pushState even for an in-page link. Let the browser emit hashchange
 * so a section hidden behind that anchor can open before scrolling. */
export function followPageAnchor(href: string) {
  if (!href.includes("#")) return;
  return (event: { preventDefault(): void }) => {
    const { location } = window;
    const target = new URL(href, location.href);
    if (target.origin !== location.origin || target.pathname !== location.pathname ||
        target.search !== location.search || !target.hash) return;
    event.preventDefault();
    location.hash = target.hash;
  };
}
