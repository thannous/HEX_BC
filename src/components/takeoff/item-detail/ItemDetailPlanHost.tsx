"use client";

import { createContext, memo, useContext, type ReactNode } from "react";

import { pagePosition, usePageStatus, type PageTrailItem } from "@/components/shell/page-status";
import { useItemDetailPlan, type ItemDetailPageFrame, type ItemDetailPlan } from "./ItemDetailPlanPane";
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

/** The point of the page, in its own points, in the middle of what the floating panels leave free. */
const viewedPoint = ({ free, offset, scale }: ItemDetailPageFrame) =>
  ({ x: (free.x + free.width / 2 - offset.x) / scale, y: (free.y + free.height / 2 - offset.y) / scale });

type WorkspaceProps = {
  shown: boolean;
  poste?: { itemId: string; designation: string };
  /** Where the page stands, said in the shell's status bar before the plan and its page; its parent step is the way back. */
  trail?: readonly PageTrailItem[] | null;
  /** The way back, which the trail's parent step takes on a plain press. */
  onBack?: () => void;
  children: (workspace: ItemPlanWorkspace) => ReactNode;
};

// A gesture settles and the PDF is repainted entirely inside the host. The list of postes and
// their panels only need the document, page and search results, which stay the same during a zoom.
const PlanWorkspace = memo(function PlanWorkspace({
  view, page, pageCount, onPage, bringOn, shown, trail, onBack, children, planAreasVerified, planAreasWrongCopy, poste, pdfPage, optionalContent, contentHash, borrowText, latest,
}: WorkspaceProps & { latest?: ItemDetailPageFrame["latest"] } & Pick<ItemDetailPlan, "view" | "page" | "pageCount" | "borrowText" | "pdfPage" | "optionalContent" | "contentHash" | "onPage" | "bringOn" | "planAreasVerified" | "planAreasWrongCopy">) {
  const sheetFacts = shown && view ? { sheet: view.plan.name, page: pagePosition(page, pageCount) } : null;
  usePageStatus(trail || sheetFacts ? { trail, ...sheetFacts } : null, onBack);
  const search = useItemDetailPlanSearch({ plan: { view, page, pageCount, onPage, bringOn, borrowText }, enabled: shown,
    target: poste && { ...poste, pdfPage, optionalContent, contentHash, near: () => latest ? viewedPoint(latest()) : null } });
  return children({ search, pageCount, planAreasVerified, planAreasWrongCopy });
});

export function ItemDetailPlanHost({ options, ...workspace }: WorkspaceProps & {
  options: Parameters<typeof useItemDetailPlan>[0];
}) {
  const plan = useItemDetailPlan(options);
  return <PlanContext.Provider value={plan}>
    <PlanWorkspace {...workspace} view={plan.view} borrowText={plan.borrowText} pdfPage={plan.pdfPage} contentHash={plan.contentHash} optionalContent={plan.optionalContent} latest={plan.pageFrame?.latest} page={plan.page} pageCount={plan.pageCount}
      onPage={plan.onPage} bringOn={plan.bringOn} planAreasVerified={plan.planAreasVerified} planAreasWrongCopy={plan.planAreasWrongCopy} />
  </PlanContext.Provider>;
}
