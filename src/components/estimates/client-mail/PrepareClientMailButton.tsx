"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { MailIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

// The panel only opens on click: keep it out of the bundle of the estimate page.
const PrepareClientMailSheet = dynamic(
  () => import("./PrepareClientMailSheet").then((module) => ({ default: module.PrepareClientMailSheet })),
  { ssr: false, loading: () => null },
);

/**
 * « Préparer le mail » (TI-859), beside the PDF of a version: opens the subject and the body of the client mail, to
 * copy. Apart from the send and status actions: it sends nothing and changes nothing. The panel stays mounted once
 * opened, so a text retouched by hand is still there if it is closed by mistake; another version starts afresh.
 */
export function PrepareClientMailButton({ versionId }: Readonly<{ versionId: string }>) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="md"
        leftIcon={<MailIcon aria-hidden="true" />}
        data-testid="prepare-client-mail"
        onClick={() => {
          setOpened(true);
          setOpen(true);
        }}
      >
        Préparer le mail
      </Button>
      {opened ? <PrepareClientMailSheet key={versionId} versionId={versionId} open={open} onOpenChange={setOpen} /> : null}
    </>
  );
}
