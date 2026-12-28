"use client";
import Link from "next/link";
import useSWR from "swr";
import { readVerticalStatusesAction } from "@/app/dashboard/affaires/_actions/takeoff-vertical-register-poste";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { takeoffItemSendLandingHref } from "@/lib/takeoff/apply-landing";
import { verticalStatusLabels } from "@/lib/takeoff/vertical-send-contracts";
import type { VerticalStatus } from "@/lib/takeoff/vertical-status";

export function useVerticalStatuses(projectId:string, ids:string[], revision:string) {
  return useSWR(ids.length ? ["verticales-au-devis",projectId,ids,revision] : null,
    async () => unwrapTakeoffActionResult(await readVerticalStatusesAction(projectId,ids)), { shouldRetryOnError:false });
}

export function VerticalPosteStatus({ projectId, rows, active, error }: { projectId:string; rows?:VerticalStatus[]; active:boolean; error?:boolean }) {
  if (error) return <span>État de l&apos;envoi indisponible.</span>;
  if (!rows) return null;
  if (!rows.length) return active ? <span>Pas encore au devis</span> : null;
  return <span className="block space-y-1">{rows.map(row => <span className="block" key={row.version_id}>
    <strong>V{row.version_number} - {verticalStatusLabels[row.status]}</strong>
    {row.sent_quantity !== null && ` - part au devis ${row.sent_quantity.toLocaleString("fr-FR")} ${row.sent_unit ?? ""}`}
    {row.quantity !== null && row.line_id && <> - <Link className="underline" href={takeoffItemSendLandingHref(row.version_id,
      {lines_written:[row.line_id],sections_created:[]})}>ligne chiffrée à {row.quantity.toLocaleString("fr-FR")} {row.line_unit}</Link></>}
    {row.reason && ` - ${row.reason}`}
    {row.receipt_id && <> - <Link className="underline" href={`/dashboard/affaires/${projectId}/takeoff/liaisons-verticales?recu=${row.receipt_id}`}>Reçu</Link></>}
  </span>)}</span>;
}
