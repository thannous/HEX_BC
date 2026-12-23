import Link from "next/link";

import { cn } from "@/lib/utils";

type StatTone = "default" | "brand" | "success" | "warning" | "danger" | "info";

const VALUE_TONE: Record<StatTone, string> = {
  default: "text-foreground",
  brand: "text-brand-accent-dark",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
};

type StatCardProps = {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: StatTone;
  icon?: React.ReactNode;
  href?: string;
  className?: string;
};

/**
 * One key figure. Renders a `<div>` pair for use inside a `<dl>` grid (StatGrid), so the
 * label/value relation is exposed to assistive technologies. No live region: figures that
 * change with filters must not be re-announced on every change.
 */
export function StatCard({ label, value, hint, tone = "default", icon, href, className }: StatCardProps) {
  return (
    <div
      data-slot="stat" className={cn(
        "relative min-w-0 border-s border-t border-border-subtle p-4",
        href && "transition-colors hover:bg-muted has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-[-2px] has-[a:focus-visible]:outline-ring",
        className
      )}
    >
      <dt className="typo-meta flex items-center gap-2">
        {icon ? <span aria-hidden="true" className="text-subtle-foreground [&_svg]:size-4">{icon}</span> : null}
        {href ? (
          // Stretched link: the whole card is clickable while the dt/dd structure stays valid.
          <Link href={href} className="min-w-0 truncate outline-none after:absolute after:inset-0 after:content-['']">
            {label}
          </Link>
        ) : (
          <span className="min-w-0 wrap-anywhere">{label}</span>
        )}
      </dt>
      <dd className={cn("mt-1 text-2xl font-medium tabular-nums tracking-heading", VALUE_TONE[tone])}>
        {value}
      </dd>
      {hint ? <dd className="mt-1 text-xs text-muted-foreground">{hint}</dd> : null}
    </div>
  );
}

/** The figures of a page in one card, hairlines between them: each figure draws its start and top lines, shifted by one
 *  pixel so the outer ones fall outside the card. Two columns on a phone, up to four on a wide screen. */
export function StatGrid({
  children,
  label,
  className,
}: {
  children: React.ReactNode;
  label?: string;
  className?: string;
}) {
  return (
    <div data-slot="card" className="overflow-hidden rounded-card border border-border bg-surface">
      <dl aria-label={label} className={cn("-ms-px -mt-px grid grid-cols-2 lg:grid-cols-4", className)}>
        {children}
      </dl>
    </div>
  );
}
