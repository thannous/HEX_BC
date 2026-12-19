import { isRecord } from "@/lib/value-guards";
import { briefLotLabels } from "./brief-lots";
import { readScopeInstruction, type ScopeInstruction } from "./scope-instruction";

// The edit RPC saves the decision and the remapped sources in one revision.
// project_object holds the original proposal while a decision is in effect.
export function studyObjectOverride(metadata: unknown) {
  const value = isRecord(metadata) && typeof metadata.study_object === "string" ? metadata.study_object.trim() : "";
  return value && value.length <= 400 ? value : undefined;
}

export function hasEditedSummary(metadata: unknown) {
  return isRecord(metadata) && isRecord(metadata.member_edits) && metadata.member_edits.summary === true;
}

// The other rubrics are supplied separately, with their own sources. Do not
// reintroduce a stale generated interpretation as a second statement of scope.
export function briefSummary(input: {
  projectObject: string;
  scopeInstruction?: ScopeInstruction;
  summaryEdited?: boolean;
  summary: string;
  lots: readonly string[];
  receivedPieces: unknown;
}) {
  const lots = input.lots;
  const count = Array.isArray(input.receivedPieces) ? input.receivedPieces.length : 0;
  return [
    input.scopeInstruction && "Consigne prioritaire · " + input.scopeInstruction.text,
    input.summaryEdited && input.summary && "Précision de l’équipe · " + input.summary,
    count > 0 && (count === 1 ? "1 pièce reçue" : count + " pièces reçues"),
    lots.length > 0 && "Lots concernés · " + lots.join(", "),
  ].filter(Boolean).join("\n") || input.projectObject;
}

type BriefContextRow = {
  project_object: string;
  summary: string;
  lots: unknown;
  generation_metadata?: unknown;
  received_pieces?: unknown;
};

// Keep generation receipts and other private metadata out of the consumption
// model. Only the explicit decision and the approved content are needed.
export function resolveBriefContext<T extends BriefContextRow>(input: T) {
  const { generation_metadata: metadata, ...row } = input;
  const project_object = studyObjectOverride(metadata) ?? row.project_object;
  const lots = Array.isArray(row.lots)
    ? briefLotLabels(row.lots.filter((lot): lot is string => typeof lot === "string")) : [];
  const summary = briefSummary({
    projectObject: project_object,
    scopeInstruction: readScopeInstruction(metadata),
    summaryEdited: hasEditedSummary(metadata),
    summary: row.summary,
    lots,
    receivedPieces: row.received_pieces,
  });
  return { ...row, project_object, summary, lots };
}
