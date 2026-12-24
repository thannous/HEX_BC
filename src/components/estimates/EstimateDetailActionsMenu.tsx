"use client";

import { BookOpenIcon, ChevronDownIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { DuplicateEstimateButton } from "@/components/estimates/DuplicateEstimateButton";
import { EstimatePdfDownloadButton } from "@/components/estimates/EstimatePdfDownloadButton";
import { SaveAsTemplateButton } from "@/components/estimates/SaveAsTemplateButton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { EstimateStatus } from "@/lib/estimates/status";

type EstimateDetailActionsMenuProps = {
  versionId: string;
  versionStatus: EstimateStatus;
  canEditVersion: boolean;
  canOpenReference: boolean;
};

/**
 * Secondary actions of the read-only estimate page. A popover (not a menu) because the
 * actions open their own dialogs, which must stay mounted while they are in use.
 */
export function EstimateDetailActionsMenu({
  versionId,
  versionStatus,
  canEditVersion,
  canOpenReference,
}: Readonly<EstimateDetailActionsMenuProps>) {
  const router = useRouter();
  if (!canEditVersion && !canOpenReference && versionStatus !== "draft") return null;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            size="md"
            rightIcon={<ChevronDownIcon aria-hidden="true" />}
            data-testid="estimate-detail-more-actions"
          />
        }
      >
        Plus d&apos;actions
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-64 gap-1 p-2 pointer-coarse:[&_:is(a,button)]:min-h-11"
        aria-label="Autres actions sur la version"
      >
        {canOpenReference ? (
          <Link className={buttonVariants({ variant: "ghost", size: "md", className: "w-full justify-start" })}
            href={`/dashboard/estimates/${versionId}/source-review`} prefetch={false}>
            <BookOpenIcon aria-hidden="true" />
            Référence CCTP
          </Link>
        ) : null}
        {/* A PDF prepared here lifts « PDF absent »: the page is read again, its send blockers with it (TI-691). */}
        {versionStatus === "draft" && <EstimatePdfDownloadButton versionId={versionId} versionStatus={versionStatus}
          label="Préparer le PDF pour l'envoi" onSuccess={() => router.refresh()} />}
        {canEditVersion ? <SaveAsTemplateButton versionId={versionId} /> : null}
        {canEditVersion ? <DuplicateEstimateButton versionId={versionId} /> : null}
      </PopoverContent>
    </Popover>
  );
}
