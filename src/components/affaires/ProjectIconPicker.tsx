"use client";

import { useState } from "react";

import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";

export type ProjectIconKey = "building" | "house" | "factory" | "office" | "renovation";

export const PROJECT_ICONS: Record<ProjectIconKey, { label: string; path: string }> = {
  building: {
    label: "Immeuble",
    path: "M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2 M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2 M10 6h4 M10 10h4 M10 14h4 M10 18h4",
  },
  house: {
    label: "Maison",
    path: "M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5Z M9 21V13h6v8",
  },
  factory: {
    label: "Industriel",
    path: "M2 20h20V8l-6 4V8l-6 4V4H2v16Z M6 14h2v3H6Z M12 14h2v3h-2Z M18 14h2v3h-2Z",
  },
  office: {
    label: "Bureau",
    path: "M3 21V3h18v18H3Z M7 7h2v2H7Z M7 11h2v2H7Z M7 15h2v2H7Z M11 7h2v2h-2Z M11 11h2v2h-2Z M11 15h2v2h-2Z M15 7h2v2h-2Z M15 11h2v2h-2Z M15 15h2v2h-2Z",
  },
  renovation: {
    label: "Rénovation",
    path: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z",
  },
};

export const PROJECT_ICON_KEYS = Object.keys(PROJECT_ICONS) as ProjectIconKey[];

type ProjectIconPickerProps = {
  value: ProjectIconKey;
  onChange: (key: ProjectIconKey) => void;
  size?: number;
};

export function ProjectIconPicker({ value, onChange, size = 44 }: ProjectIconPickerProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="relative self-stretch">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          className="group relative flex h-full w-24 flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed border-border px-4 py-2 transition-colors hover:border-primary hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title="Changer l'icone du projet"
          aria-label={`Changer l'icone du projet (${PROJECT_ICONS[value].label})`}
        >
          <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="text-subtle-foreground transition-colors group-hover:text-primary"
          >
            <path d={PROJECT_ICONS[value].path} />
          </svg>
          <span className="text-micro font-medium text-muted-foreground transition-colors group-hover:text-primary">
            {PROJECT_ICONS[value].label}
          </span>
          <span
            aria-hidden="true"
            className="absolute -bottom-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-surface bg-border text-muted-foreground transition-colors group-hover:bg-primary group-hover:text-primary-foreground"
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
            </svg>
          </span>
        </PopoverTrigger>

        <PopoverContent align="start" className="w-auto gap-2 p-2">
          <PopoverTitle className="px-1 text-micro font-semibold uppercase tracking-wider text-subtle-foreground">
            Type de projet
          </PopoverTitle>
          <div className="flex gap-1">
            {PROJECT_ICON_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={key === value}
                onClick={() => {
                  onChange(key);
                  setOpen(false);
                }}
                className={`flex flex-col items-center gap-1 rounded-control p-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  key === value
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-surface-subtle hover:text-foreground-secondary"
                }`}
                title={PROJECT_ICONS[key].label}
              >
                <svg
                  width="28"
                  height="28"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d={PROJECT_ICONS[key].path} />
                </svg>
                <span className="text-micro font-medium">{PROJECT_ICONS[key].label}</span>
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** Render a static project icon (no picker) */
export function ProjectIcon({
  iconKey,
  size = 36,
  className = "mt-1 shrink-0 text-subtle-foreground",
}: {
  iconKey: ProjectIconKey;
  size?: number;
  className?: string;
}) {
  const icon = PROJECT_ICONS[iconKey];
  if (!icon) return null;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d={icon.path} />
    </svg>
  );
}
