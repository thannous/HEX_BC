"use client";

import { KeyboardIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import styles from "../DashboardShell.module.css";

/** The status bar: the organisation on the left; the shortcuts and the version on the right. */
export function AppStatusBar({ tenantName, appVersion, appBuildId, onShowShortcuts, className }: {
  tenantName: string | null;
  appVersion: string;
  appBuildId: string | null;
  onShowShortcuts: () => void;
  className?: string;
}) {
  return (
    <footer className={cn("no-print", styles.statusBar, className)}>
      <p className={styles.statusText}>{tenantName ?? "MergeOne"}</p>
      <div className={styles.statusEnd}>
        <Button
          variant="ghost"
          size="xs"
          className={styles.statusAction}
          aria-label="Afficher les raccourcis clavier"
          onClick={onShowShortcuts}
        >
          <KeyboardIcon aria-hidden="true" strokeWidth={1.75} />
          <span>Raccourcis</span>
          <kbd className={styles.statusKey}>?</kbd>
        </Button>
        <p
          role="note"
          className={styles.statusText}
          aria-label={`Version de l'application ${appVersion}${appBuildId ? `, build ${appBuildId}` : ""}`}
        >
          {`v${appVersion}${appBuildId ? ` · ${appBuildId}` : ""}`}
        </p>
      </div>
    </footer>
  );
}
