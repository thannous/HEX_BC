"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { EstimateEditorTableProps } from "@/hooks/estimate-editor-view-props";
import type { EditorEstimateItem } from "@/lib/estimates/editor-items";
import { isKitSection, kitComponentIds } from "@/lib/estimates/kit-presentation";
import type { SaleSession } from "@/lib/estimates/sale-references/contract";
import type { SupportedEstimateCurrency } from "@/lib/money";

const Panel = dynamic(() => import("./SalePanel"), { ssr: false });
const Sales = createContext<{ open(id: string): void; components: Set<string> } | null>(null);

export function LineSalesButton({ item }: { item: EditorEstimateItem }) {
  const actions = useContext(Sales);
  if (!actions || item._pendingCreate || item.offer_choice || actions.components.has(item.id) ||
      !(isKitSection(item) || (item.item_type === "line" && item.product_id && item.pricing_status === "priced"))) return null;
  const label = "Prix de vente · " + item.title;
  return <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground"
    aria-haspopup="dialog" aria-label={label} title={label}
    onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
    onClick={event => { event.stopPropagation(); actions.open(item.id); }}>
    <History aria-hidden="true" />
  </Button>;
}

export type PanelProps = {
  items: EditorEstimateItem[];
  currency: SupportedEstimateCurrency;
  flags: EstimateEditorTableProps["qualityFlagsByItemId"];
  apply: EstimateEditorTableProps["onApplyCellPatches"];
};

export function LineSales({ children, session, ...props }: PanelProps & { session?: SaleSession; children: ReactNode }) {
  const [active, setActive] = useState<string>();
  const enabled = Boolean(session && props.apply);
  const value = useMemo(() => enabled ? { open: setActive, components: kitComponentIds(props.items) } : null, [enabled, props.items]);
  const item = active && value ? props.items.find(row => row.id === active) : undefined;
  return <Sales value={value}>
    {children}
    {session && item && <Panel {...props} item={item} query={{ ...session, subjectId: item.id }}
      key={[session.owner.tenantId, session.owner.userId, session.versionId, session.token, item.id].join(":")}
      close={() => setActive(undefined)} />}
  </Sales>;
}
