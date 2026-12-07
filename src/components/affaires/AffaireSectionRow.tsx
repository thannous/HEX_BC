"use client";

import { Fragment, useEffect, useId, useRef } from "react";
import { useAffaireNavigationLanguage } from "./use-affaire-navigation-language";

import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { pageNavigationLinkHandler, type PageNavigation } from "@/components/shell/page-navigation";
import { buttonVariants } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import "./AffaireSectionRow.css";

const WORKBENCH_CONTROL = "affaire-workbench-control h-auto min-h-11 min-w-11 gap-2 rounded-none border-x-0 border-t-0 border-b-2 px-2 text-base font-medium whitespace-nowrap";

function workbenchScrollOffset(rail: HTMLElement, control: HTMLElement | null) {
  if (!control) return 0;
  const left = rail.getBoundingClientRect().left + rail.clientLeft;
  const right = left + rail.clientWidth;
  const rect = control.getBoundingClientRect();
  return rect.left < left ? rect.left - left : Math.max(0, rect.right - right);
}

function revealWorkbenchControl(rail: HTMLElement, control: HTMLElement | null) {
  const offset = workbenchScrollOffset(rail, control);
  // Scroll only the rail so the page keeps its position on deep links and history navigation.
  if (offset) rail.scrollLeft += offset;
}

/**
 * The affaire's sections inside the page, from the navigation it hands the shell (affaire-page-navigation.tsx): the
 * same links, in the same order, on the hub (beside its dossier when there is room) and on every other affaire page.
 * From 64rem the affaire's column in the shell holds them and this row gives way (`data-repeated-by-sidebar`), whether
 * the column is shown or folded, so there is one « Navigation de l'affaire » at a time; under 64rem it is the page's
 * way through its sections besides the shell's « Menu ».
 */
export function AffaireSectionRow({ navigation: source }: { navigation: PageNavigation }) {
  const navigation = useAffaireNavigationLanguage(source);
  const railRef = useRef<HTMLElement>(null);
  const active = navigation.items.find((item) => item.current)?.id ?? null;
  const previousActive = useRef(active);
  const baseId = useId();

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const sectionChanged = previousActive.current !== active;
    previousActive.current = active;
    const current = rail.querySelector<HTMLElement>('[aria-current="page"]');
    const focused = rail.querySelector<HTMLElement>(".affaire-workbench-control:focus-visible");
    revealWorkbenchControl(rail, sectionChanged ? current : focused ?? current);
    // When history changes sections, keep keyboard focus reachable if the old control scrolled out.
    if (sectionChanged && current && Math.abs(workbenchScrollOffset(rail, focused)) > 1) {
      current.focus({ preventScroll: true });
    }

    let width = rail.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === rail.clientWidth) return;
      width = rail.clientWidth;
      const focused = rail.querySelector<HTMLElement>(".affaire-workbench-control:focus-visible");
      revealWorkbenchControl(rail, focused ?? current);
    });
    observer.observe(rail);
    return () => observer.disconnect();
  }, [active, navigation]);

  return (
    <nav
      ref={railRef}
      className="affaire-workbench-nav"
      aria-label={navigation.label}
      data-repeated-by-sidebar
      onFocus={(event) => {
        revealWorkbenchControl(event.currentTarget, event.target.closest<HTMLElement>(".affaire-workbench-control"));
      }}
    >
      {navigation.items.map((item) => {
        const countId = item.count ? `${baseId}-${item.id}-count` : undefined;
        const descriptionId = item.description ? `${baseId}-${item.id}-description` : undefined;
        const linkProps = {
          href: item.href,
          prefetch: false,
          className: buttonVariants({ variant: "ghost", className: WORKBENCH_CONTROL }),
          "aria-current": item.current ? "page" as const : undefined,
          "aria-describedby": [countId, descriptionId].filter(Boolean).join(" ") || undefined,
          "data-attention": item.count ? "" : undefined,
          onNavigate: pageNavigationLinkHandler(item),
        };
        const content = (
          <>
            {item.icon}
            {item.label}
            {item.count ? <span className="affaire-workbench-count" aria-hidden="true">{item.count}</span> : null}
          </>
        );
        return (
          <Fragment key={item.id}>
            {item.description ? (
              <Tooltip>
                <TooltipTrigger render={<NavigationLink {...linkProps} />}>{content}</TooltipTrigger>
                <TooltipContent side="bottom">{item.description}</TooltipContent>
              </Tooltip>
            ) : <NavigationLink {...linkProps}>{content}</NavigationLink>}
            {countId ? <span id={countId} hidden>{item.countLabel ?? item.count}</span> : null}
            {descriptionId ? <span id={descriptionId} hidden>{item.description}</span> : null}
          </Fragment>
        );
      })}
    </nav>
  );
}
