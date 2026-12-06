"use client";

import { ChevronDown } from "lucide-react";
import { createContext, use, useId, useState, type ReactNode } from "react";

import { DossierItemProposalForm } from "@/components/takeoff/DossierItemProposalForm";
import { TakeoffItemListAddForm } from "@/components/takeoff/TakeoffItemListActions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Tool = "propose" | "add";
type Tools = { open: Tool | null; setOpen: (tool: Tool | null) => void; ids: Record<Tool, string> };

const ToolsContext = createContext<Tools | null>(null);

function useTools() {
  const tools = use(ToolsContext);
  if (!tools) throw new Error("The list's tools need ItemListTools around them.");
  return tools;
}

/**
 * The list card's two tools that open in place, under its title: « Proposer depuis les plans » and « Ajouter un poste ».
 * One is open at a time. The buttons sit at the end of the card's title line and their sections in its body, so the state
 * is shared from around the card.
 */
export function ItemListTools({ defaultOpen = null, children }: { defaultOpen?: Tool | null; children: ReactNode }) {
  const [open, setOpen] = useState<Tool | null>(defaultOpen);
  const propose = useId();
  const add = useId();
  return <ToolsContext value={{ open, setOpen, ids: { propose, add } }}>{children}</ToolsContext>;
}

function ToolToggle({ tool, children }: { tool: Tool; children: string }) {
  const { open, setOpen, ids } = useTools();
  const expanded = open === tool;
  return (
    <Button type="button" variant="outline" size="sm" aria-expanded={expanded} aria-controls={ids[tool]}
      onClick={() => setOpen(expanded ? null : tool)}>
      {children}
      <ChevronDown aria-hidden="true" className={cn("motion-safe:transition-transform motion-safe:duration-120", expanded && "rotate-180")} />
    </Button>
  );
}

/** The list's actions at the end of its card's title line, all in outline: the page's next step keeps the ink. */
export function ItemListToolButtons({ apply, propose, add }: { apply: ReactNode; propose: boolean; add: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {apply}
      {propose ? <ToolToggle tool="propose">Proposer depuis les plans</ToolToggle> : null}
      {add ? <ToolToggle tool="add">Ajouter un poste</ToolToggle> : null}
    </div>
  );
}

/**
 * What the open tool shows, in place under the card's title on a hairline. A closed tool stays mounted, hidden: a
 * proposal already read from the plans and what was typed in the form are still there when it opens again.
 */
export function ItemListToolSections({ propose, add }: {
  propose: (Omit<Parameters<typeof DossierItemProposalForm>[0], "className"> & { formKey: string }) | null;
  add: Omit<Parameters<typeof TakeoffItemListAddForm>[0], "onCancel"> | null;
}) {
  const { open, setOpen, ids } = useTools();
  const { formKey, ...proposal } = propose ?? { formKey: "" };
  return (
    <>
      {propose ? (
        <div id={ids.propose} hidden={open !== "propose"} className="border-t border-border-subtle py-4">
          <DossierItemProposalForm key={formKey} {...(proposal as Parameters<typeof DossierItemProposalForm>[0])} />
        </div>
      ) : null}
      {add ? (
        <div id={ids.add} hidden={open !== "add"} className="border-t border-border-subtle py-4">
          <TakeoffItemListAddForm {...add} onCancel={() => {
            // The focus goes back to the button that opened the form, before the form hides.
            document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(ids.add)}"]`)?.focus();
            setOpen(null);
          }} />
        </div>
      ) : null}
    </>
  );
}
