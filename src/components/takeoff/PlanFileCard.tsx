"use client";

import { useState } from "react";
import { MapPinIcon, Trash2Icon } from "lucide-react";

import { TakeoffPlanLocationDialog } from "@/components/takeoff/TakeoffPlanLocationDialog";
import { IconButton } from "@/components/ui/icon-button";
import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";
import type { PlanFileListItem } from "@/lib/takeoff/types";

type PlanFileRowProps = {
  file: PlanFileListItem;
  onDelete: (fileId: string) => void;
  deleting?: boolean;
};

const SIZE_FORMAT = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatFileSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "-";
  if (bytes < 1024) return `${bytes} o`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${SIZE_FORMAT.format(kb)} Ko`;
  return `${SIZE_FORMAT.format(kb / 1024)} Mo`;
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

/**
 * One plan file as a nested row of its set in the plan center's register table: its name on one line, its pages,
 * size and date, its state, and its two gestures (where the plan is, removing it).
 */
export function PlanFileRow({ file, onDelete, deleting }: PlanFileRowProps) {
  const displayName = getPlanFileDisplayName(file);
  const [locationOpen, setLocationOpen] = useState(false);

  return (
    <tr data-nested="">
      <th scope="row" className="plan-center-name">
        <OneLine className="plan-center-file-name">{displayName}</OneLine>
      </th>
      <td data-figure>
        {file.page_count == null ? "—" : `${file.page_count} ${file.page_count === 1 ? "page" : "pages"}`}
      </td>
      <td data-figure className="plan-center-optional">{formatFileSize(file.file_size_bytes)}</td>
      <td className="plan-center-optional plan-center-date">{formatRelativeTime(file.created_at)}</td>
      <td>
        <span className="plan-center-state"><StateSign kind="validated" />Importé</span>
      </td>
      <td className="plan-center-actions">
        <IconButton label={`Bâtiment et niveau de ${displayName}`} icon={<MapPinIcon aria-hidden="true" />}
          className="pointer-coarse:size-11" onClick={() => setLocationOpen(true)} />
        <IconButton label={`Supprimer ${displayName}`} icon={<Trash2Icon aria-hidden="true" />}
          className="hover:text-danger pointer-coarse:size-11" disabled={deleting} onClick={() => onDelete(file.id)} />
        <TakeoffPlanLocationDialog setId={file.plan_set_id} fileId={file.id} documentName={displayName}
          open={locationOpen} onOpenChange={setLocationOpen} />
      </td>
    </tr>
  );
}
