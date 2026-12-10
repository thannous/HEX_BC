import type { ComponentProps, MouseEvent } from "react";

type LinkProps = Omit<ComponentProps<"a">, "href"> & {
  href: string;
  replace?: boolean;
  scroll?: boolean;
  prefetch?: boolean | null | "auto";
  onNavigate?: (event: { preventDefault: () => void }) => void;
};

const ROUTER_OPTIONS = new Set(["replace", "scroll", "prefetch"]);

/**
 * `next/link` as the App Router serves it in the page, for tests: under Vitest `next/link` resolves to the Pages Router's
 * link, which ignores a press without its router, so a link's own `onNavigate` (a screen's way back, its trail's parent
 * step) never runs. Here a plain press on a local link calls `onNavigate`, as the App Router's link does; a press with a
 * modifier key, or on another origin, is left to the browser. Nothing navigates (jsdom has no navigation).
 *
 *   vi.mock("next/link", async () => ({ default: (await import("@/components/navigation/ClientLink.test-utils")).ClientLink }));
 */
export function ClientLink({ href, onNavigate, onClick, children, ...props }: LinkProps) {
  // The router's own options are no attributes of the anchor.
  const rest = Object.fromEntries(Object.entries(props).filter(([key]) => !ROUTER_OPTIONS.has(key)));
  const press = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (new URL(href, window.location.href).origin !== window.location.origin) return;
    event.preventDefault();
    onNavigate?.({ preventDefault: () => undefined });
  };
  return <a href={href} {...rest} onClick={press}>{children}</a>;
}
