"use client";

import { useState } from "react";
import Link from "next/link";
import { ClipboardList, Plus } from "lucide-react";

import { EmptyState } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NotFilled } from "@/components/ui/not-filled";
import { RegisterCard } from "@/components/ui/register-card";
import { fetchMaterialRequests } from "@/lib/material-requests/client";
import { useMaterialRequestsChanged } from "@/lib/material-requests/changed";
import type { MaterialRequestListItem } from "@/lib/material-requests/contracts";

import { formatDateOnly, materialRequestHref } from "./format";
import { LoadFailure } from "./LoadFailure";
import { NewMaterialRequestDialog } from "./NewMaterialRequestDialog";
import { useRetryableLoad } from "./useRetryableLoad";
import { plural } from "@/lib/text/plural";

/**
 * Where the request stands in the purchase, in one badge, from what the list knows. Past the lines, the list does not
 * know whether a line is priced, so it says what is left rather than a step the request's own page could contradict;
 * once some lines are in an order, it counts those left behind (TI-691), so that the request does not read as done.
 * Nothing is said when the orders could not be read.
 */
function requestStage(request: MaterialRequestListItem): { label: string; variant: "neutral" | "warning" | "info" | "success" } | null {
  if (request.line_count === 0) return { label: "Lignes à saisir", variant: "neutral" };
  if (request.validated_line_count < request.line_count) return { label: "Lignes à valider", variant: "warning" };
  if (request.to_order_line_count == null) return null;
  if (request.to_order_line_count === 0) return { label: "Bons de commande faits", variant: "success" };
  if (request.has_orders) {
    return { label: `${plural(request.to_order_line_count, "ligne", "lignes")} sans bon de commande`, variant: "warning" };
  }
  return { label: "À chiffrer ou à commander", variant: "info" };
}

function RequestsTable({ projectId, requests }: Readonly<{ projectId: string; requests: readonly MaterialRequestListItem[] }>) {
  // A column no request fills is not shown.
  const needed = requests.some((request) => request.needed_on);
  const files = requests.some((request) => request.file_count > 0);
  return (
    <div className="register-table-frame overflow-x-auto">
      <table className="register-table" data-register="synthese" data-rows="airy" aria-label="Demandes de matériel">
        <thead>
          <tr>
            <th scope="col">Demande</th>
            <th scope="col" data-fold-below="48">Technicien</th>
            <th scope="col" data-fold-below="36">Lignes</th>
            {needed ? <th scope="col" data-fold-below="48">Besoin</th> : null}
            {files ? <th scope="col" data-figure data-fold-below="60">Pièces</th> : null}
            <th scope="col">État</th>
          </tr>
        </thead>
        <tbody>
          {requests.map((request) => {
            const stage = requestStage(request);
            return (
              <tr key={request.id}>
                <th scope="row">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Link href={materialRequestHref(projectId, request.id)}
                      className="inline-flex items-center font-medium text-foreground underline-offset-4 hover:underline focus-visible:rounded-tag focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11">
                      {`Demande du ${formatDateOnly(request.requested_on)}`}
                    </Link>
                    {request.is_urgent ? <Badge variant="danger">Urgent</Badge> : null}
                  </span>
                  <span data-unfold-below="48" className="text-xs font-normal text-muted-foreground">
                    {[request.technician_name, request.needed_on ? `besoin ${formatDateOnly(request.needed_on)}` : null].filter(Boolean).join(" · ")}
                  </span>
                </th>
                <td data-fold-below="48">{request.technician_name ?? <NotFilled label="Technicien non renseigné" />}</td>
                <td data-fold-below="36" className="tabular-nums">
                  {request.line_count > 0 ? `${request.validated_line_count} / ${request.line_count} validées` : <NotFilled label="Aucune saisie" />}
                </td>
                {needed ? (
                  <td data-fold-below="48">
                    {request.needed_on ? <span className="typo-data">{formatDateOnly(request.needed_on)}</span> : <NotFilled />}
                  </td>
                ) : null}
                {files ? <td data-figure data-fold-below="60">{request.file_count > 0 ? request.file_count : <NotFilled label="Aucune pièce" />}</td> : null}
                <td>{stage ? <Badge variant={stage.variant}>{stage.label}</Badge> : <NotFilled label="État non connu" />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The material requests of one affaire, most recent first as the server returns them. */
export function MaterialRequestsList({ projectId }: Readonly<{ projectId: string }>) {
  const { data: list, setData: setList, error, reload } = useRetryableLoad(
    fetchMaterialRequests, projectId, "Les demandes de matériel n’ont pas pu être chargées.",
  );
  // A request saved from the assistant's chatbox, on this page, joins the list without a reload of the page.
  useMaterialRequestsChanged(projectId, reload);
  const [creating, setCreating] = useState(false);
  /**
   * One dialog instance per opening. The dialog stays mounted once closed, and what it holds (the form,
   * a request created without its photos, the guard against a double submit) must never greet the next
   * request: a new key gives the next opening a blank dialog. The closed instance cannot be creating,
   * since the dialog refuses to close while it is.
   */
  const [opening, setOpening] = useState(0);

  if (error && !list) {
    return <LoadFailure title="Les demandes de matériel n’ont pas pu être affichées." message={error} onRetry={reload} />;
  }
  if (!list) return <LoadingState label="Chargement des demandes de matériel…" />;

  const newRequest = list.canWrite ? (
    <Button
      type="button"
      onClick={() => {
        setOpening((current) => current + 1);
        setCreating(true);
      }}
    >
      <Plus aria-hidden="true" />
      Nouvelle demande
    </Button>
  ) : null;

  return (
    <>
      <RegisterCard
        flush
        title="Demandes de matériel"
        fact={list.items.length > 0 ? plural(list.items.length, "demande", "demandes") : undefined}
        actions={list.items.length > 0 ? newRequest : undefined}
      >
        {list.items.length > 0
          ? <RequestsTable projectId={projectId} requests={list.items} />
          : <EmptyState variant="plain" icon={<ClipboardList />} title="Aucune demande de matériel" action={newRequest} />}
      </RegisterCard>
      {list.canWrite ? (
        <NewMaterialRequestDialog
          key={opening}
          open={creating}
          onRequestCreated={reload}
          onOpenChange={setCreating}
          projectId={projectId}
          technicians={list.technicians}
          onTechnicianCreated={(technician) =>
            setList((current) =>
              current ? { ...current, technicians: [...current.technicians, technician] } : current,
            )
          }
        />
      ) : null}
    </>
  );
}
