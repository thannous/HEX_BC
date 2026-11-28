"use client";

import { useEffect } from "react";
import { documentModelContext, type WebMcpTool } from "./model-context";

export function useWebMcpTools(enabled: boolean, tools: readonly WebMcpTool[]) {
  useEffect(() => {
    if (!enabled) return;
    const context = documentModelContext();
    if (typeof context?.registerTool !== "function") return;
    const registerTool = context.registerTool.bind(context);
    const controller = new AbortController();
    async function register() {
      try {
        for (const tool of tools) {
          if (controller.signal.aborted) return;
          await registerTool({
            ...tool,
            execute: (input, context) => tool.execute(input, {
              signal: context?.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal,
            }),
          }, { signal: controller.signal });
        }
      } catch {
        // A browser can reject registration. Withdraw any partial list.
        controller.abort();
      }
    }
    void register();
    return () => controller.abort();
  }, [enabled, tools]);
}
