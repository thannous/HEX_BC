"use client";

import { useIsHydrated } from "@/hooks/useIsHydrated";
import { Languages } from "lucide-react";
import { NativeSelect } from "@/components/ui/native-select";
import { isUiLanguage, languageNames, useUiLanguage } from "./ui-copy";

export function LanguagePicker() {
  const hydrated = useIsHydrated();
  const { language, choose, text, busy, error } = useUiLanguage();
  return (
    <label className="inline-flex items-center gap-1">
      <Languages size={16} aria-hidden="true" />
      <NativeSelect
        aria-label={text("Langue de l’interface")}
        value={language}
        disabled={!hydrated}
        aria-busy={busy}
        onChange={(event) => {
          const value = event.target.value;
          if (isUiLanguage(value)) choose(value);
        }}
        className="w-auto"
      >
        {Object.entries(languageNames).map(([id, name]) => (
          <option key={id} lang={id} value={id}>
            {name}
          </option>
        ))}
      </NativeSelect>
      {error && <span role="alert">{text(error)}</span>}
    </label>
  );
}
