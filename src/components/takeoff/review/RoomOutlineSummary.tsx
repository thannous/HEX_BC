"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";

import { uiString } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { downloadBlob } from "@/lib/browser-download";
import {
  exportRoomOutlinesDxf,
  formatRoomOutlineProof,
  roomOutlineExportFilename,
  roomOutlineSummaryCsv,
  type RoomOutlineSummary as RoomOutlineSummaryData,
  type RoomOutlineSummaryGroup,
} from "@/lib/takeoff/vectors/room-outline-summary";

const AREA_NUMBER = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });
const squareMetres = (value: number) => `${AREA_NUMBER.format(value)}\u00a0m²`;

export type RoomOutlineReportPayload = {
  /** Finish tag group label (e.g. "LVT-1", "Sans repère"), or null when reporting the grand total. */
  groupLabel: string | null;
  /** Total area in m² to prefill into the displayed poste's retained-quantity entry. */
  areaM2: number;
  /** Concise French geometric proof listing the retained rooms, surfaces and sheet reference. */
  proof: string;
  /** Number of rooms included in the reported total. */
  roomCount: number;
};

export type RoomOutlineReportTarget = {
  /** Label of the currently displayed poste. */
  posteLabel: string;
  /** Expected or current unit of the displayed poste, or null when unset. */
  unit: string | null;
  /** Whether the displayed poste can receive a manual retained-quantity prefill right now. */
  canReport: boolean;
  /** Concise French explanation when reporting is unavailable (unit mismatch, read-only, etc.). */
  disabledReason?: string | null;
  /** Prefills the host's retained-quantity entry form/dialog without auto-saving. */
  onReport: (payload: RoomOutlineReportPayload) => void;
};

export type RoomOutlineExportSheet = {
  sheetName: string | null;
  revision?: string | null;
  pageNumber: number;
  /** Page height in metres when the sheet has a usable unique scale, or null if DXF export is unavailable. */
  pageHeightM: number | null;
};

export function RoomOutlineSummary({
  summary,
  sheet,
  reportTarget,
  onEditRoom,
  onRemoveRoom,
  actionsDisabled = false,
}: {
  summary: RoomOutlineSummaryData;
  sheet: RoomOutlineExportSheet;
  reportTarget?: RoomOutlineReportTarget;
  onEditRoom?: (room: RoomOutlineSummaryGroup["rooms"][number]) => void;
  onRemoveRoom?: (room: RoomOutlineSummaryGroup["rooms"][number]) => void;
  actionsDisabled?: boolean;
}) {
  const [feedback, setFeedback] = useState<{ tone: "status" | "alert"; text: string } | null>(null);

  if (summary.roomCount === 0) return null;

  const hasExportablePolygon = summary.groups.some((group) =>
    group.rooms.some((room) => (room.polygonM?.length ?? 0) >= 6),
  );
  const canExportDxf = sheet.pageHeightM !== null && sheet.pageHeightM > 0 && hasExportablePolygon;

  function handleExportCsv() {
    try {
      const csv = roomOutlineSummaryCsv(summary);
      const filename = roomOutlineExportFilename(sheet.sheetName, sheet.revision, sheet.pageNumber, "csv");
      downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), filename);
      setFeedback({ tone: "status", text: filename });
    } catch (cause) {
      setFeedback({
        tone: "alert",
        text: cause instanceof Error ? cause.message : uiString("L’export CSV des pièces a échoué."),
      });
    }
  }

  function handleExportDxf() {
    if (!canExportDxf || sheet.pageHeightM === null) return;
    try {
      const file = exportRoomOutlinesDxf(summary, {
        pageHeightM: sheet.pageHeightM,
        sheetName: sheet.sheetName,
        revision: sheet.revision,
        pageNumber: sheet.pageNumber,
      });
      downloadBlob(new Blob([file.text], { type: "application/dxf" }), file.filename);
      setFeedback({
        tone: "status",
        text: file.missing
          ? `${file.filename} · ${uiString("Pièces sans contour exportable : {count}").replace("{count}", String(file.missing))}`
          : file.filename,
      });
    } catch (cause) {
      setFeedback({
        tone: "alert",
        text: cause instanceof Error ? cause.message : uiString("L’export DXF des pièces a échoué."),
      });
    }
  }

  function handleReportGroup(group: RoomOutlineSummaryGroup) {
    if (!reportTarget?.canReport) return;
    const proof = formatRoomOutlineProof({ group });
    reportTarget.onReport({
      groupLabel: group.label,
      areaM2: group.totalAreaM2,
      proof,
      roomCount: group.roomCount,
    });
  }

  function handleReportTotal() {
    if (!reportTarget?.canReport) return;
    const proof = formatRoomOutlineProof({ summary });
    reportTarget.onReport({
      groupLabel: null,
      areaM2: summary.totalAreaM2,
      proof,
      roomCount: summary.roomCount,
    });
  }

  return (
    <section
      aria-label="Synthèse des pièces par finition"
      className="space-y-2 rounded-control border border-border p-2 text-sm"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">Synthèse des pièces</p>
        <p className="text-xs font-medium tabular-nums text-muted-foreground">
          {summary.roomCount} {summary.roomCount > 1 ? "pièces" : "pièce"} · {squareMetres(summary.totalAreaM2)}
        </p>
      </header>

      <ul aria-label="Pièces groupées par repère de finition" className="space-y-2">
        {summary.groups.map((group) => (
          <li
            key={group.key || "__untagged__"}
            aria-label={group.label}
            className="space-y-1 rounded-control border border-border-subtle bg-surface-subtle p-2"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
              <span className="font-medium">{group.label}</span>
              <span className="text-xs font-semibold tabular-nums">
                {squareMetres(group.totalAreaM2)}
              </span>
            </div>
            <details className="group text-xs">
              <summary className="flex cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                <ChevronRight
                  aria-hidden="true"
                  className="size-3.5 shrink-0 transition-transform duration-[160ms] group-open:rotate-90 motion-reduce:transition-none"
                />
                <span>
                  {group.roomCount} {group.roomCount > 1 ? "pièces" : "pièce"}
                </span>
              </summary>
              <ul className="mt-1 space-y-1 pl-4">
                {group.rooms.map((room) => (
                  <li key={room.itemId} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 break-words">{room.designation}</span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {squareMetres(room.areaM2)}
                      </span>
                    </div>
                    {room.canEdit && (onEditRoom || onRemoveRoom) && (
                      <div className="flex flex-wrap gap-1">
                        {onEditRoom && (
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={actionsDisabled}
                            aria-label={`Modifier ${room.designation}`}
                            onClick={() => onEditRoom(room)}
                          >
                            Modifier
                          </Button>
                        )}
                        {onRemoveRoom && (
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={actionsDisabled}
                            aria-label={`Retirer ${room.designation}`}
                            onClick={() => onRemoveRoom(room)}
                          >
                            Retirer
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </details>
            {reportTarget && (
              <div className="pt-1">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!reportTarget.canReport}
                  title={uiString("Reporter « {group} » ({area}) dans le poste")
                    .replace("{group}", group.label)
                    .replace("{area}", squareMetres(group.totalAreaM2))}
                  onClick={() => handleReportGroup(group)}
                >
                  Reporter dans le poste
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>

      {reportTarget && summary.groups.length > 1 && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!reportTarget.canReport}
            onClick={handleReportTotal}
          >
            Reporter le total dans le poste
          </Button>
        </div>
      )}

      {reportTarget && !reportTarget.canReport && reportTarget.disabledReason && (
        <p className="text-xs text-muted-foreground">{reportTarget.disabledReason}</p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" size="xs" variant="outline" onClick={handleExportCsv}>
          Exporter en CSV
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={!canExportDxf} onClick={handleExportDxf}>
          Exporter en DXF
        </Button>
      </div>

      {feedback && (
        <p
          role={feedback.tone}
          className={feedback.tone === "alert" ? "text-xs text-danger" : "text-xs text-muted-foreground"}
        >
          {feedback.text}
        </p>
      )}
    </section>
  );
}
