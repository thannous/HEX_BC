"use client";

import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";

import type { DevVersion } from "@/app/dev-version-badge";

import styles from "./DevVersionMenu.module.css";

const dateFormat = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris",
});

export function devDate(iso: string) {
  return dateFormat.format(new Date(iso));
}

/**
 * The badge of MergeOne local: branch, commit and date of the running version, tagged DEV on a development server and
 * LOCAL on the local production build; pressed (mouse, finger or pencil), it lists the last changes. It sits in the footer
 * (status bar), in place of the application's version.
 */
export function DevVersionMenu({ version }: Readonly<{ version: DevVersion }>) {
  const [last] = version.changes;
  const local = version.build === "local";
  return (
    <Popover>
      <PopoverTrigger
        data-testid="dev-version"
        className={styles.trigger}
        aria-label={`${local ? "Version locale" : "Version de développement"} ${last.commit}, branche ${version.branch} : voir les nouveautés`}
      >
        <span className={styles.tag}>{local ? "LOCAL" : "DEV"}</span>
        <span>{`${version.branch} · ${last.commit} · ${devDate(last.committedAt)}`}</span>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-[min(26rem,calc(100vw-1rem))] gap-2">
        <PopoverTitle className="text-sm font-semibold">Nouveautés</PopoverTitle>
        <ol className="m-0 flex max-h-[min(60vh,28rem)] list-none flex-col gap-2 overflow-y-auto p-0">
          {version.changes.map((change) => (
            <li key={change.commit} className="flex flex-col">
              <span className="text-sm leading-snug">{change.subject}</span>
              <span className="font-mono text-micro text-muted-foreground">{`${change.commit} · ${devDate(change.committedAt)}`}</span>
            </li>
          ))}
        </ol>
      </PopoverContent>
    </Popover>
  );
}
