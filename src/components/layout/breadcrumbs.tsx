import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { ChevronLeft } from "lucide-react";

import { cn } from "@/lib/utils";

export type BreadcrumbItem = {
  label: string;
  href?: string;
  /** A plain press on the link (a screen's own way back): `preventDefault` keeps the router from following `href`. */
  onNavigate?: (event: { preventDefault: () => void }) => void;
};

/**
 * Trail of parent pages, at the top of the page at every width (the shell's status bar shows none). On small screens
 * only a back link to the closest parent is shown, so long names never push the page sideways.
 */
export function Breadcrumbs({
  items,
  className,
  pageTitle,
  keepCurrentOnMobile = false,
}: {
  items: BreadcrumbItem[];
  className?: string;
  /** An adjacent heading can already name the current page. */
  pageTitle?: React.ReactNode;
  keepCurrentOnMobile?: boolean;
}) {
  const endsAtHeading = typeof pageTitle === "string" && items.at(-1)?.label === pageTitle;
  const trail = endsAtHeading ? items.slice(0, -1) : items;
  if (!trail.length) return null;

  const parentIndex = items.slice(0, -1).findLastIndex(item => item.href);
  const parent = items[parentIndex];
  const linkClass =
    "rounded-control px-1 py-1 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

  return (
    <nav aria-label="Fil d'Ariane" className={cn("min-w-0 text-sm text-muted-foreground", className)}>
      {parent?.href && !keepCurrentOnMobile ? (
        <Link
          href={parent.href}
          onNavigate={parent.onNavigate}
          className={cn(linkClass, "-ms-1 inline-flex min-h-11 items-center gap-1 sm:hidden")}
        >
          <ChevronLeft aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{parent.label}</span>
        </Link>
      ) : null}
      {/* Keep the original indices: when the heading names the page, the last parent is still a link. */}
      <ol className={cn("-ms-1 min-w-0 items-center", parent && !keepCurrentOnMobile ? "hidden sm:flex" : "flex")}>
        {trail.map((item, index) => {
          const isLast = index === items.length - 1;
          return (
            <li
              key={`${item.label}-${index}`}
              className={cn("flex min-w-0 items-center", isLast && "shrink-[0.25]",
                keepCurrentOnMobile && index < parentIndex && "hidden sm:flex")}
            >
              {index > 0 ? (
                <span aria-hidden="true"
                  className={cn("shrink-0 px-1 text-subtle-foreground", keepCurrentOnMobile && index === parentIndex && "hidden sm:block")}>
                  /
                </span>
              ) : null}
              {item.href && !isLast ? (
                <Link href={item.href} onNavigate={item.onNavigate} className={cn(linkClass, "max-w-56 truncate")}>
                  {item.label}
                </Link>
              ) : (
                <span
                  className={cn("truncate px-1", isLast && "font-medium text-foreground")}
                  aria-current={isLast ? "page" : undefined}
                >
                  {item.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
