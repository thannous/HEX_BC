import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import type { ItemAggregateState } from "@/lib/takeoff/item-answer-aggregation";
import type { ItemLineDecision } from "@/lib/takeoff/item-table";
import { ITEM_DECISION_LABELS, ITEM_STATE_LABELS } from "@/lib/takeoff/item-table-labels";

/**
 * The sign before an item's state or decision: measured or accepted is done, what is still read or to decide waits on
 * someone, a failed reading blocks, a typed quantity is the chiffreur's own. A state that asks nothing (not found, to
 * measure, set aside, nothing to decide) carries no sign and is said in muted text.
 */
const STATE_SIGNS: Record<ItemAggregateState, StateSignKind | null> = {
  measured: "validated",
  uncertain: "proposed",
  incomplete: "proposed",
  reading: "proposed",
  failed: "blocking",
  to_measure: null,
  not_found: null,
};

const DECISION_SIGNS: Record<ItemLineDecision, StateSignKind | null> = {
  accepted: "validated",
  pending: "proposed",
  entered: "manual",
  set_aside: null,
  none: null,
};

function Signed({ sign, children }: { sign: StateSignKind | null; children: string }) {
  return (
    <span className={`inline-flex items-center gap-1 ${sign ? "" : "text-muted-foreground"}`}>
      {sign ? <StateSign kind={sign} /> : null}
      {children}
    </span>
  );
}

export function ItemStateLabel({ state }: { state: ItemAggregateState }) {
  return <Signed sign={STATE_SIGNS[state]}>{ITEM_STATE_LABELS[state]}</Signed>;
}

export function ItemDecisionLabel({ decision }: { decision: ItemLineDecision }) {
  return <Signed sign={DECISION_SIGNS[decision]}>{ITEM_DECISION_LABELS[decision]}</Signed>;
}

/** A measure still to look at (« À vérifier »), signed as every state that waits on someone. */
export function ItemToVerifyLabel({ children }: { children: string }) {
  return <span className="inline-flex items-center gap-1 font-sans text-warning"><StateSign kind="proposed" />{children}</span>;
}
