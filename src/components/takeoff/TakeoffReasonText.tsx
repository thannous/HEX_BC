"use client";

import { useCallback } from "react";

import { uiString, useUiLanguage } from "@/components/i18n/ui-copy";
import { translateTakeoffReason } from "@/lib/takeoff/launch-reason-copy";

/**
 * A takeoff reason reaches the screen as the French sentence the server wrote (launch-reason-copy.ts): these say it in
 * the member's language where it is shown. Any other text is shown as written.
 */
export function useTakeoffReason() {
  const { language, text } = useUiLanguage();
  return useCallback((message: string) => language === "fr" ? message : translateTakeoffReason(message, text), [language, text]);
}

export function TakeoffReasonText({ message }: { message: string }) {
  return useTakeoffReason()(message);
}

/** For a reason said outside a React render: a toast, an error kept in state. */
export const uiTakeoffReason = (message: string) => translateTakeoffReason(message, uiString);
