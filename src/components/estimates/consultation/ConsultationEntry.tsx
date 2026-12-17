"use client";

import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { buttonVariants } from "@/components/ui/button";
import { affairePurchasingHref } from "@/lib/affaires/sections";

export function ConsultationEntry({ projectId }: { projectId: string }) {
  return <NavigationLink className={buttonVariants({ variant: "outline" })}
    href={affairePurchasingHref(projectId) + "?consultations=1"}>Consultations fournisseurs</NavigationLink>;
}
