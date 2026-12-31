"use client";

import dynamic from "next/dynamic";
import { useState } from "react";

import { Button } from "@/components/ui/button";

const EstimateExplanationPanel = dynamic(
  () =>
    import("@/components/estimates/EstimateExplanationPanel").then((module) => ({
      default: module.EstimateExplanationPanel,
    })),
  {
    ssr: false,
    loading: () => null,
  }
);

type EstimateExplanationTriggerProps = {
  versionId: string;
  compareVersionId?: string | null;
  currentVersionLabel?: string | null;
  compareVersionLabel?: string | null;
};

/** Opens the explanation of what changed between two versions. */
export function EstimateExplanationTrigger({
  versionId,
  compareVersionId,
  currentVersionLabel,
  compareVersionLabel,
}: EstimateExplanationTriggerProps) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)} aria-haspopup="dialog">
        Expliquer l&apos;écart
      </Button>
      <EstimateExplanationPanel
        open={open}
        onOpenChange={setOpen}
        kind="delta"
        versionId={versionId}
        compareVersionId={compareVersionId}
        currentVersionLabel={currentVersionLabel}
        compareVersionLabel={compareVersionLabel}
        surfaceLabel="Explication de l'écart entre versions"
      />
    </>
  );
}
