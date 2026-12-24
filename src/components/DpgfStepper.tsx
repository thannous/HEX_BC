"use client";

import { usePathname } from "next/navigation";

import { StepsBar } from "@/components/ui/steps-bar";

const STEPS = [
  { id: "import", title: "Import", href: "/dashboard/imports" },
  { id: "columns", title: "Colonnes", href: "/dashboard/mappings" },
  { id: "link", title: "Liaison catalogue", href: "/dashboard/catalogue" },
];

/** Progress through the DPGF flow. The steps before the current one are done only for a chosen import. */
export function DpgfStepper({ importId }: { importId?: string | null }) {
  const pathname = usePathname();
  const currentIndex = STEPS.findIndex(({ href }) => pathname?.startsWith(href));

  return (
    <StepsBar
      label="Étapes du flux DPGF"
      className="mb-6"
      steps={STEPS.map(({ id, title, href }, index) => ({
        id,
        title,
        href: importId && index > 0 ? `${href}?import_id=${encodeURIComponent(importId)}` : href,
        state: index === currentIndex ? "current" : importId && index < currentIndex ? "done" : "upcoming",
      }))}
    />
  );
}
