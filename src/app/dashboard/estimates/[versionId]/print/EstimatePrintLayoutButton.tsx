"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Settings2Icon } from "lucide-react";

import { EstimatePdfLayoutModal } from "@/components/estimates/EstimatePdfLayoutModal";
import { Button } from "@/components/ui/button";
import { writeEstimatePdfLayoutSearchParams, type EstimatePdfLayoutOptions } from "@/lib/estimates/pdf-layout";
import { NativePdfActions } from "./NativePdfActions";

type EstimatePrintLayoutButtonProps = {
  versionId: string;
  revision: number;
  initialLayout: EstimatePdfLayoutOptions;
  /** La mise en page d'une copie émise est scellée. */
  locked: boolean;
};

export function EstimatePrintLayoutButton({
  versionId, revision, initialLayout, locked,
}: Readonly<EstimatePrintLayoutButtonProps>) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);

  const handleConfirm = (layout: EstimatePdfLayoutOptions) => {
    const params = writeEstimatePdfLayoutSearchParams(layout, new URLSearchParams(searchParams.toString()));
    params.delete("auto_print");
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <NativePdfActions versionId={versionId} revision={revision} layout={initialLayout}>
        {!locked && <Button variant="outline" size="md" type="button" onClick={() => setOpen(true)}
          leftIcon={<Settings2Icon aria-hidden="true" />}>
          Mise en page
        </Button>}
      </NativePdfActions>
      {!locked && (
        <EstimatePdfLayoutModal
          open={open}
          onOpenChange={setOpen}
          versionId={versionId}
          requiresDraftLock={false}
          initialLayout={initialLayout}
          confirmLabel="Appliquer"
          output="pdf"
          onConfirm={handleConfirm}
        />
      )}
    </div>
  );
}
