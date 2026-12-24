"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";

import { PageActionsMenu } from "@/components/data-table/PageActionsMenu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ModelCheckDialog } from "./model-check/ModelCheckDialog";

/** « Plus » on the Métrés page: its other pages, then the comparison with a BIM model, whose window outlives the menu. */
export function TakeoffMoreActions({ links, ...comparison }: Readonly<{
  links: ReadonlyArray<{ label: string; href: string }>;
} & Omit<ComponentProps<typeof ModelCheckDialog>, "open" | "onOpenChange">>) {
  const [comparing, setComparing] = useState(false);
  return (
    <>
      <PageActionsMenu label="Autres actions du métré" showText>
        {links.map(({ label, href }) => (
          <DropdownMenuItem key={href} render={<Link href={href} />}>{label}</DropdownMenuItem>
        ))}
        <DropdownMenuItem onSelect={() => setComparing(true)}>Comparer à la maquette</DropdownMenuItem>
      </PageActionsMenu>
      <ModelCheckDialog {...comparison} open={comparing} onOpenChange={setComparing} />
    </>
  );
}
