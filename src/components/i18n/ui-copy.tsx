"use client";

import {
  createContext,
  createElement,
  useContext,
  type ReactNode,
  type ElementType,
} from "react";

export const languageNames = {
  fr: "Français",
} as const;
export type UiLanguage = keyof typeof languageNames;
export function isUiLanguage(value: unknown): value is UiLanguage {
  return value === "fr";
}
const identity = (s: string) => s;
/** Returns the French interface copy as written (multi-language UI is currently disabled). */
export const uiString = identity;
const FRENCH_CONTEXT: {
  language: UiLanguage;
  choose(value: UiLanguage): void;
  text(value: string): string;
  busy: boolean;
  error: string;
} = {
  language: "fr",
  choose: () => {},
  text: identity,
  busy: false,
  error: "",
};
const Locale = createContext(FRENCH_CONTEXT);
export const useUiLanguage = () => useContext(Locale);
export function UiLanguageProvider({ children }: { children: ReactNode }) {
  return <Locale.Provider value={FRENCH_CONTEXT}>{children}</Locale.Provider>;
}
/** Renders French interface text with optional `{name}` placeholder substitution. */
export function UiText({
  value,
  before = "",
  after = "",
  values,
}: {
  value: string;
  before?: string;
  after?: string;
  values?: Readonly<Record<string, string | number>>;
}) {
  return before + uiFill(value, values) + after;
}
/** Fills `{name}` placeholders in a message for an attribute where UiText cannot go. */
export function uiFill(message: string, values?: Readonly<Record<string, string | number>>) {
  return values ? message.replace(/\{(\w+)\}/g, (token, key: string) => Object.hasOwn(values, key) ? String(values[key]) : token) : message;
}
export function UiHost({
  tag,
  fields: _fields,
  ...props
}: {
  tag: ElementType;
  fields: string[];
  [key: string]: unknown;
}) {
  void _fields;
  return createElement(tag, props);
}
