import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";

import { Breadcrumbs, type BreadcrumbItem } from "@/components/layout/breadcrumbs";

import "./journey.css";

/** Stage of the affaire journey a screen belongs to, as named on the hub. */
export type JourneyStageLabel = "Cadrage" | "Étude" | "Remise" | "Achats";

/**
 * The single page heading of a journey screen: trail, the meta line that situates the page (the affaire it belongs to),
 * one h1, the journey stage beside it (outside the h1 so the heading keeps its exact name), one line of context and
 * few actions.
 */
export function JourneyPageHeader({
  breadcrumbs,
  meta,
  title,
  stage,
  context,
  actions,
}: Readonly<{
  breadcrumbs?: BreadcrumbItem[];
  /** Small monospace capitals above the title row: what the page belongs to, never a second title. */
  meta?: ReactNode;
  title: ReactNode;
  stage?: JourneyStageLabel;
  context?: ReactNode;
  actions?: ReactNode;
}>) {
  return (
    <header className="journey-page-heading">
      <div>
        {breadcrumbs?.length ? <Breadcrumbs items={breadcrumbs} className="mb-2" /> : null}
        {meta ? <p className="typo-meta journey-page-meta">{meta}</p> : null}
        <div className="journey-title-row">
          <h1 className="journey-page-title">{title}</h1>
          {stage ? <span className="journey-tag">{stage}</span> : null}
        </div>
        {context ? <p className="journey-page-context">{context}</p> : null}
      </div>
      {actions ? <div className="journey-page-actions">{actions}</div> : null}
    </header>
  );
}

/**
 * The heading of one of the page's sections, under its Lora title: an h2 in Geist that never outsizes that title, a tag
 * beside it, one muted line of context or facts under it, the section's actions at its end. On a column narrower than
 * 40rem the actions go under the title.
 */
export function JourneySectionHeader({
  title,
  tag,
  context,
  actions,
  headingId,
}: Readonly<{
  title: ReactNode;
  /** A `Badge` beside the title, outside the h2 so the heading keeps its exact name. */
  tag?: ReactNode;
  /** One line: a sentence, or the section's facts (« 8 points ouverts »). A block, so it may hold its own paragraph. */
  context?: ReactNode;
  actions?: ReactNode;
  headingId?: string;
}>) {
  return (
    <header className="journey-section-heading">
      <div className="journey-section-heading-row">
        <div className="min-w-0">
          <div className="journey-title-row">
            <h2 id={headingId} className="journey-section-title">{title}</h2>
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

/** « Repères » beside the main panel: a few facts, then quiet links and folded help. */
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

/** Explanations, history and expert settings: one quiet line until opened. */
export function JourneyHelp({ summary, children }: Readonly<{ summary: ReactNode; children: ReactNode }>) {
  return (
    <details className="journey-help">
      <summary>
        <span>{summary}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </summary>
      <div>{children}</div>
    </details>
  );
}
