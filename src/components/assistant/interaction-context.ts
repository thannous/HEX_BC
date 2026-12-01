"use client";

import { createContext } from "react";

import type { AssistantWorkflow } from "@/lib/assistant/workflow-contract";

import type { EstimateSelection } from "./dock-context";

export const AssistantInteractionContext = createContext<{
  selection: EstimateSelection | null;
  materialDraftOnPage: boolean;
  showWorkflow(workflow: AssistantWorkflow): boolean;
} | null>(null);
