import type { ReactNode } from "react";

import type { BreadcrumbItem } from "./breadcrumbs";
import { PageHead, type PageHeadProps } from "./page-head";

type PageHeaderProps = Omit<PageHeadProps, "trail" | "facts" | "below"> & {
  /** The trail as the page knows it. Its last item, when it has no address, is the page itself: the title says it. */
  breadcrumbs?: BreadcrumbItem[];
  /** One line under the title, only for what the page does not already show. */
  description?: ReactNode;
};

/** The head of a page that stands alone (a list, a setting, a form): the shared `PageHead`, fed by its breadcrumbs. */
export function PageHeader({ breadcrumbs = [], description, ...head }: Readonly<PageHeaderProps>) {
  const trail = breadcrumbs.at(-1)?.href ? breadcrumbs : breadcrumbs.slice(0, -1);
  return <PageHead {...head} trail={trail} facts={description} />;
}
