"use client";

import { createContext, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";

const ApprovalTarget = createContext(false);

export function useApprovalTarget() {
  return useContext(ApprovalTarget);
}

function subscribe(listener: () => void) {
  window.addEventListener("hashchange", listener);
  window.addEventListener("popstate", listener);
  return () => {
    window.removeEventListener("hashchange", listener);
    window.removeEventListener("popstate", listener);
  };
}

const isTarget = () => window.location.hash === "#approval";
const serverTarget = () => false;

// The detail page can stream a placeholder before the approval form is mounted.
export function EstimateApprovalSection({ children }: { children: ReactNode }) {
  const section = useRef<HTMLElement>(null);
  const targeted = useSyncExternalStore(subscribe, isTarget, serverTarget);
  useEffect(() => {
    if (!targeted) return;
    section.current?.focus({ preventScroll: true });
    section.current?.scrollIntoView?.({ block: "start" });
  }, [targeted]);

  return (
    <section id="approval" ref={section} tabIndex={-1} aria-label="Approbation du devis"
      hidden={!children && !targeted}
      className={`scroll-mt-24 rounded-card ${targeted ? "order-first ring-2 ring-warning ring-offset-2" : ""}`}>
      <ApprovalTarget.Provider value={targeted}>
        {children ?? <p className="p-4 text-sm">Approbations indisponibles. Actualisez la page pour réessayer.</p>}
      </ApprovalTarget.Provider>
    </section>
  );
}
