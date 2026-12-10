"use client";

import { createContext, memo, useContext, type ReactNode } from "react";

import { pagePosition, usePageStatus } from "@/components/shell/page-status";
import { useItemDetailPlan, type ItemDetailPlan } from "./ItemDetailPlanPane";
import { useItemDetailPlanSearch } from "./ItemDetailPlanSearch";

const PlanContext = createContext<ItemDetailPlan | null>(null);

/** Only the frame and the controls around it follow the PDF's pan, zoom and paint state. */
export function WithItemPlan({ children }: { children: (plan: ItemDetailPlan) => ReactNode }) {
  const plan = useContext(PlanContext);
  if (!plan) throw new Error("WithItemPlan requires ItemDetailPlanHost.");
  return children(plan);
}

export type ItemPlanWorkspace = {
  search: ReturnType<typeof useItemDetailPlanSearch>;
  pageCount: ItemDetailPlan["pageCount"];
} & Pick<ItemDetailPlan, "planAreasVerified" | "planAreasWrongCopy">;

type WorkspaceProps = {
  shown: boolean;
  searchOpen: boolean;
  onOpenSearch: () => void;
  children: (workspace: ItemPlanWorkspace) => ReactNode;
};

// A gesture settles and the PDF is repainted entirely inside the host. The list of postes and
// their panels only need the document, page and search results, which stay the same during a zoom.
const PlanWorkspace = memo(function PlanWorkspace({
  view, page, pageCount, onPage, bringOn, shown, searchOpen, onOpenSearch, children, planAreasVerified, planAreasWrongCopy,
}: WorkspaceProps & Pick<ItemDetailPlan, "view" | "page" | "pageCount" | "onPage" | "bringOn" | "planAreasVerified" | "planAreasWrongCopy">) {
  usePageStatus(shown && view ? { sheet: view.plan.name, page: pagePosition(page, pageCount) } : null);
  const search = useItemDetailPlanSearch({ plan: { view, page, pageCount, onPage, bringOn }, enabled: shown,
    open: searchOpen, onOpen: onOpenSearch });
  return children({ search, pageCount, planAreasVerified, planAreasWrongCopy });
});

export function ItemDetailPlanHost({ options, ...workspace }: WorkspaceProps & {
  options: Parameters<typeof useItemDetailPlan>[0];
}) {
  const plan = useItemDetailPlan(options);
  return <PlanContext.Provider value={plan}>
    <PlanWorkspace {...workspace} view={plan.view} page={plan.page} pageCount={plan.pageCount}
      onPage={plan.onPage} bringOn={plan.bringOn} planAreasVerified={plan.planAreasVerified} planAreasWrongCopy={plan.planAreasWrongCopy} />
  </PlanContext.Provider>;
}
