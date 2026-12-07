import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { PublishPageTrail } from "@/components/shell/page-trail";
import { ChevronLeft } from "lucide-react";

import { cn } from "@/lib/utils";

export type BreadcrumbItem = {
  label: string;
  href?: string;
};

/**
 * Trail of parent pages. On small screens only a back link to the closest parent is shown,
 * so long affaire names never push the page sideways. From 64rem the application shell's status
 * bar shows the same trail (page-trail.tsx) and this copy gives way; outside the shell it stays.
 */
export function Breadcrumbs({
  items,
  className,
  keepCurrentOnMobile = false,
}: {
  items: BreadcrumbItem[];
  className?: string;
  keepCurrentOnMobile?: boolean;
}) {
  if (items.length === 0) return null;

  const parentIndex = items.slice(0, -1).findLastIndex(item => item.href);
  const parent = items[parentIndex];
  const linkClass =
    "rounded-control px-1 py-1 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

  return (
    <nav aria-label="Fil d'Ariane" className={cn("min-w-0 text-sm text-muted-foreground", className)} data-repeated-by-header="">
      <PublishPageTrail items={items} />
      {parent?.href && !keepCurrentOnMobile ? (
        <Link
          href={parent.href}
          className={cn(linkClass, "-ms-1 inline-flex min-h-11 items-center gap-1 sm:hidden")}
        >
          <ChevronLeft aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{parent.label}</span>
        </Link>
      ) : null}
      {/* The look of the shell's trail: the parents muted, « / » between them, the page on screen in the foreground; the
          parents shorten first. */}
      <ol className={cn("-ms-1 min-w-0 items-center", parent && !keepCurrentOnMobile ? "hidden sm:flex" : "flex")}>
        {items.map((item, index) => {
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
                <Link href={item.href} className={cn(linkClass, "max-w-56 truncate")}>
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
