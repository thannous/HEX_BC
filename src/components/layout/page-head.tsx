import type { ReactNode } from "react";

import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { cn } from "@/lib/utils";

import "./page-head.css";

/** A parent page in a head's trail: its name (a word of the interface, given translated, or a subject's own name) and
 *  its address. */
export type PageTrailItem = {
  label: ReactNode;
  /** Left out while the parent cannot be reached (an import under way): the name stays, without its link. */
  href?: string;
  /** A plain press on the link (a screen's own way back): `preventDefault` keeps the router from following `href`. */
  onNavigate?: (event: { preventDefault: () => void }) => void;
};

export type PageHeadProps = {
  /** The parents, first to last; the page itself is the title that ends the trail. */
  trail?: readonly PageTrailItem[];
  /** The one h1 of the page. */
  title: ReactNode;
  titleTestId?: string;
  /** A `Badge` beside the title (a status), outside the h1 so the heading keeps its exact name. */
  tag?: ReactNode;
  /** A short muted fact after the tag: « 12 affaires ». */
  context?: ReactNode;
  /** The page's few actions, at the end of the title's row: the outlined ones, the « Plus » menu, then the one ink
   *  action, always last. When they do not fit, they go under the title and its facts; a lone icon button stays. */
  actions?: ReactNode;
  /** Line 2: one muted line that says what the page does not already show; none when there is nothing to say. */
  facts?: ReactNode;
  /** What stands directly under the head, inside its frame: a subject's row of sections. */
  below?: ReactNode;
  className?: string;
};

/**
 * The head of every page of the app, the same at every width. Line 1: the trail, a « Fil d'Ariane » list whose parents
 * are muted links and whose last item is the page's h1 (always the same font and size), then the page's tag, its
 * context muted and its actions at the row's end; the row wraps, nothing is cut. Line 2, only when there is one. Tabs
 * and sections go under the head, never above it. A page without parents has no trail to announce: its h1 stands alone.
 */
export function PageHead({ trail = [], title, titleTestId, tag, context, actions, facts, below, className }: Readonly<PageHeadProps>) {
  const heading = (
    <h1 className="page-head-title" data-testid={titleTestId} aria-current={trail.length ? "page" : undefined}>{title}</h1>
  );
  return (
    <div className={cn("page-head-frame", className)}>
      <header className="page-head">
        <div className="page-head-lead">
          <div className="page-head-row">
            {trail.length ? (
              <nav aria-label="Fil d'Ariane" className="page-head-trail">
                <ol>
                  {trail.map((item, index) => (
                    <li key={`${index}-${item.href ?? ""}`}>
                      {item.href ? (
                        <NavigationLink href={item.href} prefetch={false} onNavigate={item.onNavigate} className="page-head-link">
                          {item.label}
                        </NavigationLink>
                      ) : (
                        <span className="page-head-context">{item.label}</span>
                      )}
                      <span className="page-head-separator" aria-hidden="true">/</span>
                    </li>
                  ))}
                  <li>{heading}</li>
                </ol>
              </nav>
            ) : heading}
            {tag}
            {context ? <span className="page-head-context">{context}</span> : null}
          </div>
          {facts ? <p className="page-head-facts">{facts}</p> : null}
        </div>
        {actions ? <div className="page-head-actions">{actions}</div> : null}
      </header>
      {below}
    </div>
  );
}
