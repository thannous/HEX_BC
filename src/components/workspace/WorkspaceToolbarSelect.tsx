"use client";

import * as React from "react";
import { ToolbarInput } from "@ui-sdk/react/toolbar";
import { ChevronDown } from "lucide-react";

import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

import styles from "./workspace.module.css";

export type WorkspaceToolbarOption = { value: string; label: string };

/**
 * A reading of the toolbar that is also the way to change it: « Page 7 · 2 / 5 pages lues » between the page arrows
 * opens the list of every page. A native select (the system's picker on a tablet) laid over the reading, which it
 * shows in the toolbar's mono figures, with one chevron. One tab stop with its siblings: Left and Right (Home, End)
 * move along the toolbar. Up and Down are the platform's: on macOS they open the list; on Windows and Linux they choose
 * the previous or next option at once (each press turns the page), and a letter jumps to the next option it starts.
 * Being a field, it never passes a key to the screen's bare-key decisions (bareKeyMayDecide). Its name says what it
 * chooses (« Page lue »), its value the option chosen, the reading its description.
 */
export function WorkspaceToolbarSelect({ label, value, options, onValueChange, children }: Readonly<{
  /** Names the select: « Page lue ». */
  label: string;
  value: string;
  /** Every choice, worded as the list shows it. */
  options: readonly WorkspaceToolbarOption[];
  onValueChange: (value: string) => void;
  /** What the toolbar reads while the select is closed. */
  children: React.ReactNode;
}>) {
  const readingId = React.useId();
  return (
    <span className={cn(styles.toolbarText, "relative inline-flex min-h-9 flex-none items-center gap-2 rounded-control",
      "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-ring hover:bg-muted hover:text-foreground",
      "pointer-coarse:min-h-11")}>
      <span id={readingId} aria-hidden="true">{children}</span>
      <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
      {/* The select and its own chevron are transparent over the reading: the reading and this chevron are what shows. */}
      <ToolbarInput render={<NativeSelect wrapperClassName="absolute inset-0 opacity-0" />} aria-label={label} aria-describedby={readingId}
        value={value}
        // The part is typed as the text field it renders by default; rendered as a select, its value is the option's.
        onChange={(event) => onValueChange(event.currentTarget.value)}
        className="h-full min-h-0">
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </ToolbarInput>
    </span>
  );
}
