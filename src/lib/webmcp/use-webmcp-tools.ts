"use client";

import { useEffect } from "react";
import { documentModelContext, type WebMcpTool } from "./model-context";
import { registerDesktopReadTools } from "./desktop-tools";

export function useWebMcpTools(enabled: boolean, tools: readonly WebMcpTool[]) {
  useEffect(() => {
    if (!enabled) return;
    const releaseDesktop = registerDesktopReadTools(tools);
    const context = documentModelContext();
    if (typeof context?.registerTool !== "function") return releaseDesktop;
    const registerTool = context.registerTool.bind(context);
    const controller = new AbortController();
    async function register() {
      try {
        // Declare the whole group in this turn. Chrome can discover the first tool before the first promise settles.
        await Promise.all(tools.map(async tool => {
          if (controller.signal.aborted) return;
          await registerTool({
            ...tool,
            execute: (input, context) => tool.execute(input, {
              signal: context?.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal,
            }),
          }, { signal: controller.signal });
        }));
      } catch {
        // A browser can reject registration. Withdraw any partial list.
        controller.abort();
      }
    }
    const ready = register();
    // A client-side navigation may register tools after the initial discovery window.
    try { context.waitForToolsUntil?.(ready); } catch { /* Registration is still valid. */ }
    return () => { controller.abort(); releaseDesktop(); };
  }, [enabled, tools]);
}
