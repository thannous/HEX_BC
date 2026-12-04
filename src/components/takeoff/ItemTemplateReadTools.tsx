"use client";

import { useMemo } from "react";

import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

import { itemTemplateReadWebMcpTools } from "./item-template-webmcp";

/** The templates page's WebMCP tools without an editor open (TI-741): list the templates and read one. */
export function ItemTemplateReadTools({ tenantId, enabled }: { tenantId: string; enabled: boolean }) {
  const tools = useMemo(() => itemTemplateReadWebMcpTools(tenantId), [tenantId]);
  useWebMcpTools(enabled, tools);
  return null;
}
