"use client";

import { useMemo } from "react";

import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

import { itemTemplateReadWebMcpTools } from "./item-template-webmcp";

/** The templates page's WebMCP tools without an editor open (TI-741): list the templates and read one. */
export function ItemTemplateReadTools({ tenantId, userId, enabled }: { tenantId: string; userId: string; enabled: boolean }) {
  const tools = useMemo(() => itemTemplateReadWebMcpTools(tenantId, userId), [tenantId, userId]);
  useWebMcpTools(enabled, tools);
  return null;
}
