import { cn } from "@/lib/utils";

type PageSectionProps = {
  title: React.ReactNode;
  /** Localized title when the source title also provides a stable heading ID. */
  headingContent?: React.ReactNode;
  /** Heading id; derived from a string title when omitted. */
  id?: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  headingLevel?: 2 | 3;
  /** `card` wraps the section in a surface; `plain` only adds the heading row. */
  variant?: "card" | "plain";
  /** Remove the body padding (tables, lists that run edge to edge). */
  flush?: boolean;
  children: React.ReactNode;
  className?: string;
};

function slugify(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function PageSection({
  title,
  headingContent,
  id,
  description,
  actions,
  headingLevel = 2,
  variant = "card",
  flush = false,
  children,
  className,
}: PageSectionProps) {
  const headingId = id ?? (typeof title === "string" ? `section-${slugify(title)}` : undefined);
  const Heading = `h${headingLevel}` as const;
  const isCard = variant === "card";

  return (
    <section
      aria-labelledby={headingId}
      data-slot={isCard ? "card" : undefined}
      className={cn(isCard && "min-w-0 overflow-hidden rounded-card border border-border bg-surface", className)}
    >
      <div
        className={cn(
          "flex flex-wrap justify-between gap-4",
          description ? "items-start" : "items-center",
          isCard ? "border-b border-border-subtle px-card py-section-y" : "mb-4"
        )}
      >
        <div className="min-w-0">
          <Heading id={headingId} className="text-lg leading-snug font-semibold text-foreground">
            {headingContent ?? title}
          </Heading>
          {description ? <p className="mt-1 text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      <div className={cn(isCard && !flush && "p-card")}>{children}</div>
    </section>
  );
}
