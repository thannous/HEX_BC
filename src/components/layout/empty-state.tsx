import { cn } from "@/lib/utils";

type HeadingLevel = 1 | 2 | 3 | 4;

type EmptyStateProps = {
  icon?: React.ReactNode;
  title: React.ReactNode;
  /** One short sentence, only when the title and the action do not say it all. */
  description?: React.ReactNode;
  /** Button(s) or link(s) that let the user get out of the empty state. */
  action?: React.ReactNode;
  headingLevel?: HeadingLevel;
  /** `card`: dashed panel; `plain`: no frame (inside an existing card); `compact`: inline, smaller. */
  variant?: "card" | "plain" | "compact";
  className?: string;
};

/** Nothing to show here: a short title and the action that gets out of it. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  headingLevel = 3,
  variant = "card",
  className,
}: EmptyStateProps) {
  const Heading = `h${headingLevel}` as const;
  const compact = variant === "compact";

  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center",
        variant === "card" && "rounded-control border border-dashed border-border bg-surface-subtle px-6 py-8",
        variant === "plain" && "px-6 py-8",
        compact && "px-4 py-6",
        className
      )}
    >
      {icon ? (
        <div
          aria-hidden="true"
          className={cn(
            "mb-2 text-subtle-foreground [&_svg]:shrink-0",
            compact ? "[&_svg]:size-4" : "[&_svg]:size-5"
          )}
        >
          {icon}
        </div>
      ) : null}
      <Heading className={cn("font-semibold text-foreground", compact ? "text-sm" : "text-base")}>
        {title}
      </Heading>
      {description ? (
        <p className={cn("mt-1 max-w-md text-muted-foreground", compact ? "text-xs" : "text-sm")}>
          {description}
        </p>
      ) : null}
      {action ? <div className={cn("flex flex-wrap justify-center gap-2", compact ? "mt-2" : "mt-4")}>{action}</div> : null}
    </div>
  );
}

/** Empty state spanning a whole table body. */
export function EmptyTableRow({
  colSpan,
  ...props
}: EmptyStateProps & { colSpan: number }) {
  return (
    <tr>
      <td colSpan={colSpan} className="p-0">
        <EmptyState variant="plain" {...props} />
      </td>
    </tr>
  );
}
