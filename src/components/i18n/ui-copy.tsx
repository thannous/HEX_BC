"use client";

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type ElementType,
} from "react";

export const languageNames = {
  fr: "Français",
  en: "English",
  de: "Deutsch",
  es: "Español",
  it: "Italiano",
  "pt-BR": "Português (Brasil)",
  nl: "Nederlands",
  pl: "Polski",
  ru: "Русский",
  hi: "हिन्दी",
  ta: "தமிழ்",
  ms: "Bahasa Melayu",
  vi: "Tiếng Việt",
  ja: "日本語",
  ko: "한국어",
  "zh-Hans": "简体中文",
} as const;
export type UiLanguage = keyof typeof languageNames;
const preference = "mergeone.ui.language";
export function isUiLanguage(value: unknown): value is UiLanguage {
  return typeof value === "string" && Object.hasOwn(languageNames, value);
}
type Dictionary = Record<string, string>;
const identity = (s: string) => s;
let browserDictionary: Dictionary = {};
const lookup = (messages: Dictionary, value: string) => {
  const key = value.replace(/\s+/gu, " ").trim();
  // The number was already converted by the measuring tool. Its physical unit must stay attached to it.
  if (
    /^[\s/()±·:.,+\-]*(?:mm[²³]?|cm[²³]?|dm[²³]?|km[²³]?|m[²³]?|ml|kg|kWh|kW|kVA|Pa|kPa|MPa|mL|L|h|min|s|°C|kN|u)[\s/()±·:.,+\-]*$/u.test(
      key,
    )
  )
    return value;
  return Object.hasOwn(messages, key) && typeof messages[key] === "string" ? messages[key] : value;
};
/** For literal feedback created by a client-side action, outside a React render. */
export const uiString = (value: string) =>
  typeof window === "undefined" ? value : lookup(browserDictionary, value);
const Locale = createContext<{
  language: UiLanguage;
  choose(value: UiLanguage): void;
  text(value: string): string;
  busy: boolean;
  error: string;
}>({
  language: "fr",
  choose: () => {},
  text: identity,
  busy: false,
  error: "",
});
export const useUiLanguage = () => useContext(Locale);
export function UiLanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<UiLanguage>("fr"),
    [messages, setMessages] = useState<Dictionary>({});
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const choose = useCallback(async (value: UiLanguage) => {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setError("");
    setBusy(value !== "fr");
    try {
      let dictionary: Dictionary = {};
      if (value !== "fr") {
        const response = await fetch("/locales/ui/" + value + ".json", { signal: request.signal });
        if (!response.ok) throw Error();
        dictionary = await response.json();
      }
      if (request.signal.aborted) return;
      browserDictionary = dictionary;
      setMessages(dictionary);
      setLanguage(value);
      document.documentElement.lang = value;
      try {
        localStorage.setItem(preference, value);
      } catch {
        /* Storage is optional in private windows. */
      }
    } catch {
      if (!request.signal.aborted) setError("Impossible de charger la langue.");
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }, []);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(preference);
      if (isUiLanguage(saved) && saved !== "fr") void choose(saved);
    } catch {
      /* first visit */
    }
    return () => active.current?.abort();
  }, [choose]);
  const text = useCallback(
    (value: string) => {
      return language === "fr" ? value : lookup(messages, value);
    },
    [messages, language],
  );
  return <Locale.Provider value={{ language, choose, text, busy, error }}>{children}</Locale.Provider>;
}
/** The build marks source literals exclusively. Values from a dossier never enter this lookup. */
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
  const translated = useUiLanguage().text(value);
  return before + uiFill(translated, values) + after;
}
/** A translated message with its `{name}` fields filled: for an attribute, where UiText cannot go. */
export function uiFill(message: string, values?: Readonly<Record<string, string | number>>) {
  return values ? message.replace(/\{(\w+)\}/g, (token, key: string) => Object.hasOwn(values, key) ? String(values[key]) : token) : message;
}
export function UiHost({
  tag,
  fields,
  ...props
}: {
  tag: ElementType;
  fields: string[];
  [key: string]: unknown;
}) {
  const { text } = useUiLanguage();
  const translated = { ...props };
  for (const name of fields) {
    const value = props[name];
    if (typeof value === "string") translated[name] = text(value);
  }
  return createElement(tag, translated);
}
