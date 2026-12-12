"use client";

import { useId, useState } from "react";
import { ChevronDownIcon, PlusIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

import { DevisUploader } from "./DevisUploader";
import { DevisList, type DevisItem } from "./DevisList";

type DevisManagerProps = {
  orderId: string;
  initialItems: DevisItem[];
  canManage: boolean;
  /** What the drop zone invites to join; an order of an affaire takes its quotes on its request (TI-691). */
  hint?: string;
};

export function DevisManager({
  orderId,
  initialItems,
  canManage,
  hint,
}: DevisManagerProps) {
  const [showUploader, setShowUploader] = useState(
    canManage && initialItems.length === 0
  );
  const uploaderId = useId();

  return (
    <DevisList
      orderId={orderId}
      initialItems={initialItems}
      canManage={canManage}
      uploadAction={canManage && (
        <Button type="button" size="sm" variant="ghost" aria-expanded={showUploader}
          aria-controls={showUploader ? uploaderId : undefined}
          aria-label={showUploader ? "Replier la zone de dépôt" : "Ajouter des documents"}
          onClick={() => setShowUploader(current => !current)}>
          {showUploader ? <ChevronDownIcon aria-hidden="true" className="rotate-180" /> : <><PlusIcon aria-hidden="true" />Ajouter</>}
        </Button>
      )}
      uploader={canManage && showUploader && (
        <div id={uploaderId} className="space-y-2">
          {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
          <DevisUploader orderId={orderId} canManage compact />
        </div>
      )}
    />
  );
}
