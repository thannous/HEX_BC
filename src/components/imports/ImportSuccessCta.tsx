"use client";

import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";

type ImportSuccessCtaProps = {
  importId: string;
  onDismiss: () => void;
};

export function ImportSuccessCta({
  importId,
  onDismiss,
}: ImportSuccessCtaProps) {
  return (
    <Alert
      variant="success"
      action={(
        <>
          <Button variant="outline" onClick={onDismiss}>
            Importer un autre fichier
          </Button>
          <Link
            href={`/dashboard/mappings?import_id=${importId}`}
            className={buttonVariants({ variant: "primary" })}
          >
            Associer les colonnes
            <ArrowRightIcon aria-hidden="true" />
          </Link>
        </>
      )}
    >
      <h2 className="font-semibold">Fichier importé</h2>
    </Alert>
  );
}
