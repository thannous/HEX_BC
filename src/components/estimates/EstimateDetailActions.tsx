"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import { BookOpenCheckIcon, ChevronDownIcon, GitCompareArrowsIcon, MailIcon } from "lucide-react";
import { useRouter } from "next/navigation";

import { DuplicateEstimateButton } from "@/components/estimates/DuplicateEstimateButton";
import { EstimatePdfDownloadButton } from "@/components/estimates/EstimatePdfDownloadButton";
import { SaveAsTemplateButton } from "@/components/estimates/SaveAsTemplateButton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { EstimateStatus } from "@/lib/estimates/status";

// The panel only opens on click: keep it out of the bundle of the estimate page.
const PrepareClientMailSheet = dynamic(
  () => import("./client-mail/PrepareClientMailSheet").then((module) => ({ default: module.PrepareClientMailSheet })),
  { ssr: false, loading: () => null },
);

const ITEM = "w-full justify-start";
const LINK_ITEM = buttonVariants({ variant: "ghost", size: "md", className: ITEM });

/**
 * What the head of an estimate's page keeps under « Plus d’actions ». A popover (not a menu) because its actions open
 * their own dialogs, which must stay mounted while they are in use. The mail panel (TI-859) stands outside it and stays
 * mounted once opened, so a text retouched by hand is still there if it is closed by mistake.
 */
export function EstimateDetailActions({ versionId, versionStatus, canEditVersion, canCompare, canStudy, canPrepareMail, canOpenReference }: Readonly<{
  versionId: string;
  versionStatus: EstimateStatus;
  canEditVersion: boolean;
  canStudy?: boolean;
  /** Another version of the affaire exists and the member may read it. */
  canCompare: boolean;
  canPrepareMail: boolean;
  canOpenReference: boolean;
}>) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mail, setMail] = useState({ open: false, opened: false });
  const base = `/dashboard/estimates/${versionId}`;
  if (!canEditVersion && versionStatus !== "draft" && !canCompare && !canPrepareMail && !canOpenReference) return null;
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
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
        <PopoverContent align="end" className="w-64 gap-1 p-2 pointer-coarse:[&_:is(a,button)]:min-h-11" aria-label="Autres actions sur la version">
          {canStudy && canEditVersion && versionStatus === "draft" ? (
            <Link className={LINK_ITEM} href={`${base}/contre-etude`} prefetch={false}>
              <GitCompareArrowsIcon aria-hidden="true" />Contre-étude
            </Link>
          ) : null}
          {canCompare ? (
            <Link className={LINK_ITEM} href={`${base}/diff`}><GitCompareArrowsIcon aria-hidden="true" />Comparer</Link>
          ) : null}
          {canOpenReference ? (
            <Link className={LINK_ITEM} href={`${base}/source-review`} prefetch={false}>
              <BookOpenCheckIcon aria-hidden="true" />Référence CCTP
            </Link>
          ) : null}
          {canPrepareMail ? (
            <Button type="button" variant="ghost" size="md" className={ITEM} leftIcon={<MailIcon aria-hidden="true" />}
              data-testid="prepare-client-mail"
              onClick={() => {
                setOpen(false);
                setMail({ open: true, opened: true });
              }}>
              Préparer l&apos;e-mail
            </Button>
          ) : null}
          {/* A PDF prepared here lifts « PDF absent »: the page is read again, its send blockers with it (TI-691). */}
          {versionStatus === "draft" ? <EstimatePdfDownloadButton versionId={versionId} versionStatus={versionStatus}
            onSuccess={() => router.refresh()} /> : null}
          {canEditVersion ? <SaveAsTemplateButton versionId={versionId} /> : null}
          {canEditVersion ? <DuplicateEstimateButton versionId={versionId} /> : null}
        </PopoverContent>
      </Popover>
      {mail.opened ? (
        <PrepareClientMailSheet versionId={versionId} open={mail.open}
          onOpenChange={(next) => setMail({ open: next, opened: true })} />
      ) : null}
    </>
  );
}
