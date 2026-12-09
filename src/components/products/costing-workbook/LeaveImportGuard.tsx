"use client";

import { useEffect, useRef, useState } from "react";

import { usePathname } from "next/navigation";

import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

/**
 * The question before the import page is left while it holds the office's own work (lot 4b), which lives in the page
 * only. `warn`: the browser asks before a reload, a close or another site. `guardLinks`: an in-app link asks first.
 *
 * Next offers no hook on every client navigation (only `onNavigate` per link), so a link of the page or of the shell
 * is caught here before Next's own click handler, which leaves alone a click whose default is prevented. Back and
 * forward, and navigations started from code, are not caught.
 */
export function LeaveImportGuard({ warn, guardLinks, title = "Quitter l’import ?",
  description = "Les corrections, lignes écartées et familles choisies seront perdues. Exportez les corrections pour les garder." }: Readonly<{
  warn: boolean;
  guardLinks: boolean;
  /** The question and what is lost, for another page that holds work of its own (the import's by default). */
  title?: string;
  description?: string;
}>) {
  const [leaving, setLeaving] = useState<HTMLAnchorElement | null>(null);
  const leavingRef = useRef(false);
  // Left by « Quitter », the page is not asked about again, even when Next falls back to a full navigation. Only a
  // new address that keeps the page mounted ends the leaving.
  const pathname = usePathname();
  useEffect(() => {
    leavingRef.current = false;
  }, [pathname]);

  useEffect(() => {
    if (!warn) return;
    const ask = (event: BeforeUnloadEvent) => {
      if (!leavingRef.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [warn]);

  useEffect(() => {
    if (!guardLinks) return;
    function ask(event: MouseEvent) {
      if (leavingRef.current || event.defaultPrevented || event.button !== 0
        || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      const target = new URL(link.href, window.location.href);
      if (target.origin !== window.location.origin) return;
      if (target.pathname === window.location.pathname && target.search === window.location.search) return;
      event.preventDefault();
      setLeaving(link);
    }
    document.addEventListener("click", ask, true);
    return () => document.removeEventListener("click", ask, true);
  }, [guardLinks]);

  function leave() {
    const link = leaving;
    setLeaving(null);
    if (!link) return;
    leavingRef.current = true;
    if (!link.isConnected) {
      // A menu that closed took its link along: the page is left by the address the link gave.
      window.location.assign(link.href);
      return;
    }
    link.click();
  }

  return (
    <AlertDialog open={leaving !== null} onOpenChange={(open) => { if (!open) setLeaving(null); }}>
      <AlertDialogContent>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>Rester</AlertDialogCancel>
          <Button variant="danger" onClick={leave}>Quitter</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
