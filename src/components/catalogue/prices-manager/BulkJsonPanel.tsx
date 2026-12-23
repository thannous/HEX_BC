"use client";

import { useState } from "react";

import { XIcon } from "lucide-react";

import { fetchApi } from "@/components/catalogue/api";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/feedback/toast-provider";

type BulkJsonPanelProps = {
  onCompleted: () => Promise<void> | void;
  /** « Mode avancé » is opened from the page's « … » menu and closed here. */
  onClose: () => void;
};

const DEFAULT_BULK_PAYLOAD = JSON.stringify(
  [
    {
      supplier_id: "",
      product_id: "",
      unit_price_cents: 0,
      currency: "EUR",
      valid_from: null,
      valid_to: null,
      source: null,
      notes: null,
    },
  ],
  null,
  2
);

export function BulkJsonPanel({ onCompleted, onClose }: Readonly<BulkJsonPanelProps>) {
  const toast = useToast();
  const [isBulkRunning, setIsBulkRunning] = useState(false);
  const [bulkPayload, setBulkPayload] = useState(DEFAULT_BULK_PAYLOAD);

  async function onBulkCreate() {
    let parsedPayload: unknown;

    try {
      parsedPayload = JSON.parse(bulkPayload);
    } catch {
      toast.error({ title: "Le JSON saisi est invalide." });
      return;
    }

    setIsBulkRunning(true);

    try {
      const result = await fetchApi<{ created_count: number; mode: string }>("/api/prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "bulk-create", items: parsedPayload }),
      });

      toast.success({
        title: `Création en masse terminée : ${result.created_count} ligne(s) créée(s).`,
      });
      await onCompleted();
    } catch (bulkError) {
      toast.error({
        title: "Erreur",
        description:
          bulkError instanceof Error
            ? bulkError.message
            : "Impossible d'exécuter la création en masse.",
      });
    } finally {
      setIsBulkRunning(false);
    }
  }

  return (
    <section
      aria-labelledby="prices-bulk-json-title"
      data-slot="card" className="min-w-0 overflow-hidden rounded-card border border-border bg-surface shadow-card"
    >
      <div className="flex items-start justify-between gap-4 border-b border-border px-card py-section-y">
        <div className="min-w-0">
          <h2 id="prices-bulk-json-title" className="text-base font-semibold text-foreground">Mode avancé</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Collez un tableau JSON pour créer plusieurs prix en une seule fois.
          </p>
        </div>
        <Button variant="ghost" size="sm" leftIcon={<XIcon aria-hidden="true" />} onClick={onClose}>
          Fermer
        </Button>
      </div>

      <div className="px-card py-section-y">
        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor="prices-bulk-json">Prix au format JSON</FieldLabel>
          <Textarea
            id="prices-bulk-json"
            className="font-mono text-xs"
            value={bulkPayload}
            onChange={(event) => setBulkPayload(event.target.value)}
            spellCheck={false}
            rows={12}
          />
        </div>

        <div className="mt-4">
          <Button variant="primary" size="lg" onClick={() => void onBulkCreate()} loading={isBulkRunning}>
            Lancer la création en masse
          </Button>
        </div>
      </div>
    </section>
  );
}
