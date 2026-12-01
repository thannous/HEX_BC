"use client";

import { createContext } from "react";

import type { AssistantWorkflow } from "@/lib/assistant/workflow-contract";

import type { EstimateSelection, EstimateTools } from "./dock-context";

export const AssistantInteractionContext = createContext<{
  selection: EstimateSelection | null;
  materialDraftOnPage: boolean;
  showWorkflow(workflow: AssistantWorkflow): boolean;
  /** The editor's tools on this page, when it declared them. */
  estimateTools?: EstimateTools | null;
  /** Unlinked CCTP requirements of the open estimate (first page of the review), when readable. */
  cctp?: { count: number; more: boolean; open(): void } | null;
} | null>(null);
