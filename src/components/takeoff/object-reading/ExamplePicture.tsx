"use client";

import { ImageOff } from "lucide-react";

import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/** What the person framed, small. `picture`: undefined while it is drawn, null when it cannot be. */
export function ExamplePicture({ picture, label, className }: { picture: string | null | undefined; label: string; className?: string }) {
  return (
    <span className={cn("grid shrink-0 place-items-center overflow-hidden rounded-control border border-border bg-paper text-muted-foreground", className)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- drawn here or by the affaire's own route, never fetched. */}
      {picture ? <img src={picture} alt={label} className="size-full object-contain" />
        : picture === null ? <ImageOff role="img" aria-label="Image indisponible" className="size-5" />
          : <Spinner aria-label="Dessin de l’exemple" className="size-4" />}
    </span>
  );
}
