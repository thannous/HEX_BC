"use client";

import { useState } from "react";

import { TakeoffPlanLocationDialog } from "@/components/takeoff/TakeoffPlanLocationDialog";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";
import type { PlanFileListItem } from "@/lib/takeoff/types";
import { FileIcon, MapPinIcon, Trash2Icon } from "lucide-react";

type PlanFileCardProps = {
  file: PlanFileListItem;
  onDelete: (fileId: string) => void;
  deleting?: boolean;
};

export function formatFileSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "-";
  if (bytes < 1024) return `${bytes} o`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} Ko`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} Mo`;
}

export function formatRelativeTime(isoDate: string) {
  const diff = Date.now() - new Date(isoDate).getTime();
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "À l'instant";
  if (minutes < 60) return `Il y a ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Il y a ${hours}h`;
  const days = Math.floor(hours / 24);
  return `Il y a ${days}j`;
}

export function PlanFileCard({ file, onDelete, deleting }: PlanFileCardProps) {
  const displayName = getPlanFileDisplayName(file);
  const [locationOpen, setLocationOpen] = useState(false);

  return (
    <div className="flex items-center gap-4 rounded-control border border-border bg-surface px-4 py-4 text-sm transition hover:border-border-strong">
      <FileIcon className="h-5 w-5 shrink-0 text-danger" strokeWidth={1.5} aria-hidden="true" />

      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-foreground" title={displayName}>
          {displayName}
        </p>
        <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>{formatFileSize(file.file_size_bytes)}</span>
          {file.page_count != null && (
            <span>
              {file.page_count} {file.page_count === 1 ? "page" : "pages"}
            </span>
          )}
          <span>{formatRelativeTime(file.created_at)}</span>
        </p>
      </div>

      <button
        type="button"
        className="inline-flex h-8 shrink-0 items-center gap-2 rounded-control px-2 text-xs font-medium text-muted-foreground transition hover:bg-muted hover:text-foreground"
        aria-label={`Bâtiment et niveau de ${displayName}`}
        onClick={() => setLocationOpen(true)}
      >
        <MapPinIcon className="h-4 w-4" aria-hidden="true" />
        <span className="hidden sm:inline">Bâtiment et niveau</span>
      </button>
      <TakeoffPlanLocationDialog setId={file.plan_set_id} fileId={file.id} documentName={displayName}
        open={locationOpen} onOpenChange={setLocationOpen} />

      <button
        type="button"
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-subtle-foreground transition hover:bg-muted hover:text-danger disabled:opacity-50"
        aria-label={`Supprimer ${displayName}`}
        onClick={() => onDelete(file.id)}
        disabled={deleting}
      >
        <Trash2Icon className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
