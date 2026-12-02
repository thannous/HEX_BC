import { createHash } from "node:crypto";

import { getDeclaredPlanReference, isSamePlanIdentity, validPlanRevisionDecisions, type PlanRevisionDecision } from "@/lib/takeoff/plan-revision-identity";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";

export type PlanRevisionSource = Pick<TakeoffPreparationSource,
  "document_id" | "document_name" | "revision" | "content_hash" | "source_version" | "logical_document_id"
  | "plan_identity" | "declared_logical_document_id" | "inferred_logical_reference">;

type PlanVersion = Pick<TakeoffPreparationSource, "document_id" | "document_name" | "revision"> & { version: string };

export type PlanRevisionIssue = {
  issue: "replaced" | "unknown_index" | "unselected";
  read: PlanVersion;
  other: PlanVersion;
};

function versionOf(plan: PlanRevisionSource): PlanVersion {
  return { document_id: plan.document_id, document_name: plan.document_name, revision: plan.revision,
    version: plan.content_hash ?? plan.source_version };
}

function sameVersion(left: PlanRevisionSource, right: PlanRevisionSource) {
  if (left.content_hash && right.content_hash) return left.content_hash === right.content_hash;
  return left.document_id === right.document_id && Boolean(left.source_version) && left.source_version === right.source_version;
}

function reachableRevisions(replacedBy: ReadonlyMap<string, Set<string>>, from: string) {
  const pending = [...(replacedBy.get(from) ?? [])];
  const reached = new Set<string>();
  for (const id of pending) {
    if (reached.has(id)) continue;
    reached.add(id);
    pending.push(...(replacedBy.get(id) ?? []));
  }
  return reached;
}

/** Use the affaire's choices for the exact versions they address. No ordering of index labels elects a version. */
export function planRevisionSelection(plans: readonly PlanRevisionSource[], choices: readonly PlanRevisionDecision[]) {
  const decisions = validPlanRevisionDecisions(plans, choices);
  const byId = new Map(plans.map((plan) => [plan.document_id, plan]));
  const plansByHash = new Map<string, PlanRevisionSource[]>();
  for (const plan of plans) {
    if (!plan.content_hash) continue;
    const copies = plansByHash.get(plan.content_hash) ?? [];
    copies.push(plan);
    plansByHash.set(plan.content_hash, copies);
  }
  const replacedBy = new Map<string, Set<string>>();
  const distinct = new Map<string, Set<string>>();
  const historicalIdsByHash = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, from: string, to: string) => {
    const ids = map.get(from) ?? new Set<string>();
    ids.add(to);
    map.set(from, ids);
  };
  for (const { left, right } of choices) {
    for (const { document_id, content_hash } of [left, right]) {
      if (!byId.has(document_id)) add(historicalIdsByHash, content_hash, document_id);
    }
  }
  for (const { left, right, choice } of decisions) {
    if (choice === "distinct") {
      add(distinct, left.document_id, right.document_id);
      add(distinct, right.document_id, left.document_id);
    } else {
      const [retained, discarded] = choice === "left" ? [left, right] : [right, left];
      add(replacedBy, discarded.document_id, retained.document_id);
    }
  }
  const reachableById = new Map([...replacedBy.keys()].map((id) => [id, reachableRevisions(replacedBy, id)]));
  // Keep the terminal versions and expose any cycle as an unresolved choice.
  const candidates = [...byId.keys()].sort().flatMap((id) => {
    const cyclic = reachableById.get(id)?.has(id) ?? false;
    return cyclic || !replacedBy.has(id) ? [{ id, plan: byId.get(id)!, cyclic }] : [];
  });
  const cache = new Map<string, PlanRevisionIssue[]>();
  return (read: PlanRevisionSource): PlanRevisionIssue[] => {
    const key = JSON.stringify([read.document_id, read.source_version, read.content_hash, read.revision, read.document_name,
      read.logical_document_id, read.declared_logical_document_id, read.inferred_logical_reference, read.plan_identity]);
    const cached = cache.get(key);
    if (cached) return cached;
    const issues: PlanRevisionIssue[] = [];
    const original = byId.get(read.document_id);
    // An upload can recover a removed file's ID from a saved fingerprint. Apply choices only for a unique match.
    const matchingHash = !original && getDeclaredPlanReference(read) ? read.content_hash : null;
    const matchingIds = (matchingHash ? plansByHash.get(matchingHash) ?? [] : [])
      .filter((plan) => getDeclaredPlanReference(plan) && isSamePlanIdentity(read, plan)).map((plan) => plan.document_id);
    if (matchingHash && read.document_id.startsWith("upload:")) {
      matchingIds.push(...(historicalIdsByHash.get(matchingHash) ?? []));
    }
    const matchingId = matchingIds.length === 1 ? matchingIds[0] : undefined;
    const current = original ?? (matchingId ? byId.get(matchingId) : undefined);
    const sameCurrent = current && sameVersion(read, current) ? current : undefined;
    const choiceDocumentId = matchingId ?? read.document_id;
    const historicalChoices = current ? [] : choices.filter(({ left, right }) =>
      left.document_id === choiceDocumentId || right.document_id === choiceDocumentId);
    const historicalDistinct = new Set<string>();
    const hasReadVersion = Boolean(read.content_hash || read.source_version);
    const reached = new Set(hasReadVersion ? reachableById.get(current?.document_id ?? read.document_id) : undefined);
    // A disappeared file can still identify its own saved choices. Keep the current candidates, including a plan
    // previously discarded in favor of this missing file: that plan is available again, but has not been selected.
    const validHistoricalChoices = historicalChoices.length > 0
      ? validPlanRevisionDecisions([...plans, { ...read, document_id: choiceDocumentId }], historicalChoices) : [];
    for (const { left, right, choice } of validHistoricalChoices) {
      const readOnLeft = left.document_id === choiceDocumentId;
      const other = readOnLeft ? right : left;
      if (choice === "distinct") historicalDistinct.add(other.document_id);
      else if (choice === (readOnLeft ? "right" : "left")) {
        reached.add(other.document_id);
        for (const id of reachableById.get(other.document_id) ?? []) reached.add(id);
      }
    }
    const selected = candidates.filter(({ id }) => reached.has(id));
    const inheritDistinct = (sameCurrent || historicalChoices.length > 0) && selected.length > 0 && selected.every(({ cyclic }) => !cyclic);
    const disappeared = hasReadVersion && !current && matchingIds.length === 0 && historicalChoices.length === 0 && read.revision !== null;
    for (const { id, plan: other, cyclic } of candidates) {
      // The row ID alone cannot distinguish the version read from the current file at that ID.
      if (sameVersion(read, other) || (!hasReadVersion && read.document_id === id)) continue;
      const linked = read.document_id === id || reached.has(id);
      const explicitDistinct = historicalDistinct.has(id) || (sameCurrent && distinct.get(sameCurrent.document_id)?.has(id));
      if (!linked && (explicitDistinct || !isSamePlanIdentity(sameCurrent ?? read, other))) continue;
      if (!linked && inheritDistinct && selected.every((retained) => distinct.get(retained.id)?.has(id))) continue;

      const replaced = !cyclic && !explicitDistinct && (linked || disappeared);
      const issue = replaced ? "replaced" : read.revision === null ? "unknown_index" : "unselected";
      issues.push({ issue, read: versionOf(read), other: versionOf(other) });
    }
    cache.set(key, issues);
    return issues;
  };
}

function displayText(text: string, limit: number) {
  const characters = [...text];
  return characters.length <= limit ? text : `${characters.slice(0, limit - 1).join("")}…`;
}

function displayVersion(plan: PlanVersion): PlanVersion {
  return { ...plan, document_name: displayText(plan.document_name, 85), revision: plan.revision && displayText(plan.revision, 30) };
}

function planLabel(plan: PlanVersion) {
  return `« ${plan.document_name} » (indice ${plan.revision ?? "inconnu"})`;
}

/** Keep the review readable under the rule-result size limit and key the decision on every conflict. */
export function planRevisionWarning(issues: readonly PlanRevisionIssue[]) {
  const identity = (plan: PlanVersion) => [plan.document_id, plan.version, plan.revision];
  const keyed = new Map(issues.map((issue) => [JSON.stringify([issue.issue, identity(issue.read), identity(issue.other)]), issue]));
  const keys = [...keyed.keys()].sort();
  const proof = keys.slice(0, 2).map((key) => {
    const { issue, read, other } = keyed.get(key)!;
    return { issue, read: displayVersion(read), other: displayVersion(other) };
  });
  const descriptions = proof.map(({ issue, read, other }) => {
    switch (issue) {
      case "replaced": return `${planLabel(read)} est remplacé par ${planLabel(other)}`;
      case "unknown_index": return read.version
        ? `${planLabel(read)} a une autre version dans l’affaire, ${planLabel(other)}`
        : `Pour ${planLabel(read)}, vérifiez le fichier concurrent ${planLabel(other)}. La version lue reste inconnue`;
      case "unselected": return `Choisissez la version retenue entre ${planLabel(read)} et ${planLabel(other)}`;
    }
  });
  const extra = keys.length > descriptions.length ? ` ${keys.length - descriptions.length} autre(s) conflit(s) d’indice.` : "";
  return { reason: `Le plan agrandi est à vérifier, le détail ne peut faire foi. ${descriptions.join(". ")}.${extra}`,
    key: createHash("sha256").update(JSON.stringify(keys)).digest("hex"), proof };
}
