"use client";

import { createContext } from "react";

import type { AssistantCctpReport, AssistantWorkflow } from "@/lib/assistant/workflow-contract";

import type { EstimateSelection, EstimateTools } from "./dock-context";

export const AssistantInteractionContext = createContext<{
  selection: EstimateSelection | null;
  materialDraftOnPage: boolean;
  showWorkflow(workflow: AssistantWorkflow): boolean;
  /** The editor's tools on this page, when it declared them. */
  estimateTools?: EstimateTools | null;
  /** The open estimate's CCTP requirements still to arbitrate (first page of the review), when readable. */
  cctp?: { versionId: string; report: AssistantCctpReport } | null;
} | null>(null);
