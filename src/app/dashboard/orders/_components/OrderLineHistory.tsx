"use client";

import { useState } from "react";
import useSWR from "swr";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { LoadingState } from "@/components/layout/loading-state";
import { formatEUR } from "@/lib/money";
import { formatOrderQuantity } from "@/lib/purchase-orders/quantities";

type LineSnapshot = {
  designation?: unknown;
  quantity?: unknown;
  unit?: unknown;
  price_unit?: unknown;
  unit_price_ht_cents?: unknown;
};

type HistoryEvent = {
  id: string;
  occurred_at: string;
  actor_name?: string | null;
  operation: "insert" | "update" | "delete";
  before: LineSnapshot | null;
  after: LineSnapshot | null;
};

async function fetchHistory(url: string): Promise<HistoryEvent[]> {
  const response = await fetch(url, { cache: "no-store" });
  const payload = await response.json();
  if (!response.ok || payload?.ok !== true || !Array.isArray(payload.data?.events)) {
    throw new Error("Impossible de charger l'historique des lignes.");
  }
  return payload.data.events;
}

function SnapshotRow({ label, snapshot }: { label: string; snapshot: LineSnapshot }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td data-figure>
        {typeof snapshot.quantity === "number" ? formatOrderQuantity(snapshot.quantity) : "-"}
      </td>
      <td>
        {typeof snapshot.unit === "string" && snapshot.unit.trim() ? snapshot.unit : "Unité à confirmer"}
      </td>
      <td data-figure>
        {typeof snapshot.unit_price_ht_cents === "number" ? formatEUR(snapshot.unit_price_ht_cents) : "-"}
        <p className="font-sans text-xs text-muted-foreground">
          {typeof snapshot.price_unit === "string" && snapshot.price_unit.trim() ? `par ${snapshot.price_unit}` : "Unité du prix à confirmer"}
        </p>
      </td>
    </tr>
  );
}

const operationLabels = {
  insert: "Ligne ajoutée",
  update: "Ligne modifiée",
  delete: "Ligne supprimée",
};

export function OrderLineHistory({ orderId }: { orderId: string }) {
  const [open, setOpen] = useState(false);
  const { data: events, error, isLoading, mutate } = useSWR<HistoryEvent[]>(
    open ? `/api/purchase-orders/${orderId}/history` : null,
    fetchHistory
  );

  return (
    <Disclosure label="Historique des lignes" open={open} onOpenChange={setOpen} className="[overflow-wrap:anywhere]">
      {open ? (
        <div className="space-y-4">
          {isLoading ? <LoadingState label="Chargement de l'historique…" /> : null}
          {error ? (
            <Alert variant="danger" action={<Button size="sm" variant="outline" type="button" onClick={() => void mutate()}>Réessayer</Button>}>
              Impossible de charger l&apos;historique des lignes.
            </Alert>
          ) : null}
          {events?.length === 0 ? <p className="text-xs text-muted-foreground">Aucune modification de ligne enregistrée.</p> : null}
          {events?.map((event) => {
            const current = event.after ?? event.before;
            const designation = typeof current?.designation === "string" ? current.designation : "Article";
            return (
              <article key={event.id} className="border-t border-border-subtle pt-2">
                <h3 className="text-sm font-semibold">{operationLabels[event.operation]} - {designation}</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  {event.actor_name?.trim() || "Utilisateur non renseigné"}{" - "}
                  <time dateTime={event.occurred_at}>
                    {new Date(event.occurred_at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}
                  </time>
                </p>
                <div className="mt-2 overflow-x-auto">
                  <table className="register-table" data-register="atelier">
                    <caption className="sr-only">Valeurs de la ligne {designation}</caption>
                    <thead>
                      <tr>
                        <th scope="col">État</th>
                        <th scope="col" data-figure>Quantité</th>
                        <th scope="col">Unité</th>
                        <th scope="col" data-figure>P.U. HT</th>
                      </tr>
                    </thead>
                    <tbody>
                      {event.before ? <SnapshotRow label="Avant" snapshot={event.before} /> : null}
                      {event.after ? <SnapshotRow label="Après" snapshot={event.after} /> : null}
                    </tbody>
                  </table>
                </div>
              </article>
            );
          })}
        </div>
      ) : null}
    </Disclosure>
  );
}
