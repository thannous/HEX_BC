import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { PublishPageTrail } from "@/components/shell/page-trail";
import type { ReactNode } from "react";

export type ProductionRibbonBreadcrumbItem = {
  label: string;
  href?: string;
};

export function ProductionRibbon({
  children,
  ariaLabel = "Ruban de production",
  testId,
}: Readonly<{
  children: ReactNode;
  ariaLabel?: string;
  testId?: string;
}>) {
  return (
    <section
      className="production-ribbon"
      aria-label={ariaLabel}
      data-testid={testId}
    >
      {children}
    </section>
  );
}

export function ProductionRibbonHeader({
  breadcrumbs,
  title,
  description,
  titleMeta,
  metrics,
  actions,
  testId,
  titleTestId,
}: Readonly<{
  breadcrumbs: ProductionRibbonBreadcrumbItem[];
  title: string;
  description?: ReactNode;
  /** State of the document (status, save state), read next to its title. */
  titleMeta?: ReactNode;
  metrics?: ReactNode;
  actions?: ReactNode;
  testId?: string;
  titleTestId?: string;
}>) {
  return (
    <div className="production-ribbon__primary" data-testid={testId}>
      <div className="production-ribbon__identity">
        <div className="production-ribbon__context">
          {/* From 64rem the shell's status bar shows this trail, and this copy gives way. */}
          <nav
            className="production-ribbon__breadcrumb"
            aria-label="Fil d'Ariane de l'espace de production"
            data-repeated-by-header=""
          >
            <PublishPageTrail items={breadcrumbs} />
            {breadcrumbs.map((item, index) => {
              const isCurrent = index === breadcrumbs.length - 1;
              return (
                <span
                  key={`${item.label}-${index}`}
                  className="contents"
                >
                  {index > 0 ? (
                    <span
                      className="production-ribbon__breadcrumb-separator"
                      aria-hidden="true"
                    >
                      /
                    </span>
                  ) : null}
                  {item.href && !isCurrent ? (
                    <Link
                      href={item.href}
                      className="production-ribbon__breadcrumb-link"
                    >
                      {item.label}
                    </Link>
                  ) : (
                    <span
                      className="production-ribbon__breadcrumb-current"
                      aria-current={isCurrent ? "page" : undefined}
                    >
                      {item.label}
                    </span>
                  )}
                </span>
              );
            })}
          </nav>
          <div className="production-ribbon__title-row">
            <h1
              className="production-ribbon__title"
              data-testid={titleTestId}
            >
              {title}
            </h1>
            {description ? (
              <p className="production-ribbon__description">{description}</p>
            ) : null}
            {titleMeta ? (
              <div className="production-ribbon__title-meta">{titleMeta}</div>
            ) : null}
          </div>
        </div>
      </div>

      {metrics ? (
        <div className="production-ribbon__metrics">{metrics}</div>
      ) : null}

      {actions ? (
        // The frozen `.production-ribbon__actions` rule is unlayered and beats Tailwind's
        // utilities layer, hence the important `flex-wrap!`. Below 768px (frozen `min-width: 0`)
        // actions wrap instead of overflowing, each capped to the row width despite the
        // `shrink-0` of button variants. From 768px the frozen `min-width: max-content` is kept
        // on purpose: the editor's metrics column is the one meant to compress there.
        <div className="production-ribbon__actions flex-wrap! *:max-w-full">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
