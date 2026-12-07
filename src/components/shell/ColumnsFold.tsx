"use client";

import { PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import styles from "../DashboardShell.module.css";

/**
 * The one control of the left columns, from 64rem: unfolded, the rail and the page's sidebar (when it has one) stand
 * on the left; folded, both leave and the page has the width. Its home is the start of the status band, folded or not,
 * so it never moves and never covers the work; the band's content starts after it. Its name never changes:
 * aria-expanded says whether the columns are shown. It comes before them in the reading order, as a disclosure's
 * button does, so the keyboard reaches it at once on a screen that starts folded.
 */
export function ColumnsFold({ folded, controls, onToggle }: {
  folded: boolean;
  /** The ids of what it shows and hides: the rail, and the sidebar when there is one. */
  controls: string;
  onToggle: () => void;
}) {
  return (
    <Button
      variant="ghost"
      className={cn("no-print", styles.fold)}
      aria-expanded={!folded}
      aria-controls={controls}
      title={folded ? "Déplier les colonnes" : "Replier les colonnes"}
      onClick={onToggle}
    >
      {folded ? <PanelLeftOpenIcon strokeWidth={1.75} aria-hidden="true" /> : <PanelLeftCloseIcon strokeWidth={1.75} aria-hidden="true" />}
      <span className="sr-only">Colonnes de gauche</span>
    </Button>
  );
}
