"use client";

import Link from "next/link";
import { AlertTriangle, RotateCcw } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import { useScreenErrorReport } from "@/lib/observability/screen-errors";
import { cn } from "@/lib/utils";

type ErrorStateProps = {
  title: string;
  description?: React.ReactNode;
  onRetry?: () => void;
  homeHref?: string;
  homeLabel?: string;
  reloadHome?: boolean;
  digest?: string;
  headingLevel?: 1 | 2;
  className?: string;
};

/** What failed and how to get out of it, on the page's own left edge: a title, one sentence, « Réessayer » and a way back. */
export function ErrorState({
  title,
  description = "Vérifiez votre connexion, puis réessayez. Si le problème persiste, contactez votre administrateur.",
  onRetry,
  homeHref,
  homeLabel = "Retour à l'accueil",
  reloadHome = false,
  digest,
  headingLevel = 1,
  className,
}: ErrorStateProps) {
  const Heading = `h${headingLevel}` as const;

  return (
    <section
      role="alert"
      data-slot="card" className={cn(
        "flex flex-wrap items-start gap-x-4 gap-y-4 rounded-card border border-border bg-surface px-card py-8",
        className
      )}
    >
      <AlertTriangle aria-hidden="true" className="mt-1 size-5 shrink-0 text-danger" />
      {/* The actions stand at the end of the row, or under the text on a narrow screen. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div className="min-w-0 flex-1 basis-80">
          <Heading className="text-lg font-semibold text-foreground">{title}</Heading>
          <p className="mt-1 max-w-prose text-sm text-muted-foreground">{description}</p>
          {digest ? (
            <p className="mt-2 font-mono text-micro text-subtle-foreground">Référence : {digest}</p>
          ) : null}
        </div>
        {onRetry || homeHref ? (
          <div className="flex flex-wrap gap-2">
            {onRetry ? (
              <Button onClick={onRetry} leftIcon={<RotateCcw aria-hidden="true" />}>Réessayer</Button>
            ) : null}
            {homeHref ? reloadHome ? (
              <a href={homeHref} className={buttonVariants({ variant: "outline" })}>
                {homeLabel}
              </a>
            ) : (
              <Link href={homeHref} className={buttonVariants({ variant: "outline" })}>
                {homeLabel}
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/**
 * Body of every route `error.tsx`: reports the error once, names the screen that failed and
 * offers a retry (Next 16 `retry` re-fetches the segment) plus a way back.
 */
export function RouteError({
  error,
  retry,
  title,
  source,
  homeHref = "/dashboard",
  reloadHome = false,
}: {
  error: Error & { digest?: string };
  retry?: () => void;
  title: string;
  source: string;
  homeHref?: string;
  reloadHome?: boolean;
}) {
  useScreenErrorReport(error, source);
  // A rejected dynamic import is cached for the lifetime of the page.
  const retryPage = error.name === "ChunkLoadError" ? () => window.location.reload() : retry;

  return (
    <ErrorState title={title} onRetry={retryPage} homeHref={homeHref} reloadHome={reloadHome} digest={error.digest} />
  );
}
