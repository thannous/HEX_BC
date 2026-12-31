import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";

import { PageHead, type PageHeadProps, type PageTrailItem } from "@/components/layout/page-head";

/** A parent page in a head's trail, which always leads back to it. */
export type JourneyTrailItem = PageTrailItem & { href: string };

/** The head of a journey screen: the shared `PageHead`. */
export function JourneyPageHead(head: Readonly<Omit<PageHeadProps, "titleTestId" | "className">>) {
  return <PageHead {...head} />;
}

/**
 * The heading of one of the page's sections. The page's title already names the section, so the h2 is read out, not
 * shown: it keeps the outline without saying the name twice on screen. What shows is a tag, one muted line of context
 * or facts, and the section's actions at its end; on a column narrower than 40rem the actions go under them.
 */
export function JourneySectionHeader({
  title,
  tag,
  context,
  actions,
}: Readonly<{
  title: ReactNode;
  /** A `Badge` beside the title, outside the h2 so the heading keeps its exact name. */
  tag?: ReactNode;
  /** One line: a sentence, or the section's facts (« 8 points ouverts »). A block, so it may hold its own paragraph. */
  context?: ReactNode;
  actions?: ReactNode;
}>) {
  return (
    <header className="journey-section-heading">
      <div className="journey-section-heading-row">
        <div className="min-w-0">
          <div className="journey-title-row">
            <h2 className="sr-only">{title}</h2>
            {tag}
          </div>
          {context ? <div className="journey-section-context">{context}</div> : null}
        </div>
        {actions ? <div className="journey-section-actions">{actions}</div> : null}
      </div>
    </header>
  );
}

/** A bordered panel whose heading names its content, with its few actions on the right. */
export function JourneyPanel({
  title,
  actions,
  children,
  headingId,
}: Readonly<{
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  headingId: string;
}>) {
  return (
    <section className="journey-panel" aria-labelledby={headingId}>
      <header className="journey-panel-heading">
        <h2 id={headingId}>{title}</h2>
        {actions ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-4">{actions}</div>
        ) : null}
      </header>
      {children}
    </section>
  );
}

/** What to do now: a title, one sentence and one primary action. */
export function JourneyNext({
  title,
  description,
  action,
}: Readonly<{
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}>) {
  return (
    <div className="journey-panel-body journey-next">
      <h3>{title}</h3>
      {description ? <p className="journey-description">{description}</p> : null}
      {action}
    </div>
  );
}

export type JourneyFact = { label: string; value: ReactNode };

/** « Repères » beside the main panel: a few facts, then quiet links. */
export function JourneyFacts({
  label,
  facts,
  children,
}: Readonly<{
  label: string;
  facts: JourneyFact[];
  children?: ReactNode;
}>) {
  return (
    <aside className="journey-facts" aria-label={label}>
      <h3>Repères</h3>
      <dl>
        {facts.map((fact) => (
          <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>{fact.value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </aside>
  );
}

export function JourneyTextLink({ href, children }: Readonly<{ href: string; children: ReactNode }>) {
  return (
    <Link className="journey-text-action" href={href}>
      {children}
      <ArrowRight size={14} aria-hidden="true" />
    </Link>
  );
}
