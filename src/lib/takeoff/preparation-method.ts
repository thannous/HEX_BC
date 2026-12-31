import type { TakeoffPreparation } from "./preparation";
import type { PreparationItemList } from "./preparation-item-list-server";

type Method = NonNullable<TakeoffPreparation["measurement_method"]>;

/** The member's choice between the list and a free detection. The conventions are confirmed again after it. */
export function chooseMeasurementMethod(draft: TakeoffPreparation, list: PreparationItemList, automatic: boolean): TakeoffPreparation {
  return { ...draft, measurement_method: { kind: automatic ? "automatic" : "item_list", list_revision: list.revision },
    conventions: { ...draft.conventions, confirmed: false } };
}

/** The proposal is derived, never saved on mount. Do not reinterpret a launch already waiting for its list. */
export function preparationMethod(state: PreparationItemList | null | undefined, choice: Method | undefined, waiting = false) {
  const offered = state?.dpgf.state === "none" && !waiting;
  const automatic = offered && (choice
    ? choice.kind === "automatic" && choice.list_revision === state.revision
    : !state.current);
  const method: Method | undefined = state && !waiting
    ? { kind: automatic ? "automatic" : "item_list", list_revision: state.revision,
      ...(!automatic && state.proposalDigest && { proposal_digest: state.proposalDigest }) }
    : undefined;
  const needsConfirmation = Boolean(method && (choice
    ? method.kind !== choice.kind || method.list_revision !== choice.list_revision || method.proposal_digest !== choice.proposal_digest
    : automatic || Boolean(method.proposal_digest)));
  return { offered, automatic, method, needsConfirmation };
}
