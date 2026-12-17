"use client";

import { useEffect, useRef, type ReactNode } from "react";

// The detail page can stream a placeholder before the approval form is mounted.
export function EstimateApprovalSection({ children }: { children: ReactNode }) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.location.hash !== "#approval") return;
    section.current?.focus({ preventScroll: true });
    section.current?.scrollIntoView?.({ block: "start" });
  }, []);

  return (
    <section id="approval" ref={section} tabIndex={-1} aria-label="Approbation du devis"
      className={`scroll-mt-24 rounded-control target:ring-2 target:ring-primary ${children ? "" : "hidden target:block"}`}>
      {children ?? <p className="p-4 text-sm">Approbations indisponibles. Actualisez la page pour réessayer.</p>}
    </section>
  );
}
