import { cn } from "@/lib/utils";

import styles from "./page-layout.module.css";

type PageLayoutProps = {
  /** The page's heading, a PageHeader. */
  header: React.ReactNode;
  /** The section's tabs, a PageTabs, right under the heading. */
  tabs?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
};

/**
 * The template every page of the dashboard follows: heading, the section's tabs, then the content. The shell (rail,
 * sidebar, status bar) frames it; the page fills only these places, so each sits at the same place on every page and a
 * change of layout is made here once.
 */
export function PageLayout({ header, tabs, children, className }: PageLayoutProps) {
  return (
    <div className={cn(styles.page, className)}>
      <div className={styles.head}>
        {header}
        {tabs}
      </div>
      <div className={styles.body}>
        <div className={styles.content}>{children}</div>
      </div>
    </div>
  );
}
