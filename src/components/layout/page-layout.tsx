import { cn } from "@/lib/utils";

import styles from "./page-layout.module.css";

export type PageWidth = "full" | "reading" | "form";

type PageLayoutProps = {
  /** The page's heading, a PageHeader. */
  header: React.ReactNode;
  /** The section's tabs, a PageTabs, right under the heading. */
  tabs?: React.ReactNode;
  /** A panel beside the content (details, facts, review); it goes under the content when the page is too narrow. */
  aside?: React.ReactNode;
  /** The panel's accessible name. */
  asideLabel?: string;
  /** full: tables and boards; reading: a document or a detail; form: one column of fields. */
  width?: PageWidth;
  children: React.ReactNode;
  className?: string;
};

/**
 * The template every page of the dashboard follows: heading, the section's tabs, the content and, beside it, an
 * optional panel. The shell (rail, sidebar, status bar) frames it; the page fills only these places, so each sits at
 * the same place on every page and a change of layout is made here once.
 */
export function PageLayout({ header, tabs, aside, asideLabel, width = "full", children, className }: PageLayoutProps) {
  return (
    <div className={cn(styles.page, className)} data-page-width={width}>
      <div className={styles.head}>
        {header}
        {tabs}
      </div>
      <div className={styles.body} data-has-aside={aside ? "true" : undefined}>
        <div className={styles.content}>{children}</div>
        {aside ? <aside aria-label={asideLabel} className={styles.aside}>{aside}</aside> : null}
      </div>
    </div>
  );
}
