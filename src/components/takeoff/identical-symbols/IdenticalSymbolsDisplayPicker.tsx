"use client";

import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { SlidersHorizontal } from "lucide-react";
import { useCallback, useId, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import {
  IDENTICAL_SYMBOLS_BACKDROPS, IDENTICAL_SYMBOLS_COLOR_TOKENS, IDENTICAL_SYMBOLS_COLORS, IDENTICAL_SYMBOLS_DISPLAY_DEFAULT,
  IDENTICAL_SYMBOLS_INTENSITIES, identicalSymbolsDisplayKey, readIdenticalSymbolsDisplay, resetIdenticalSymbolsDisplay,
  subscribeIdenticalSymbolsDisplay, writeIdenticalSymbolsDisplay, type IdenticalSymbolsDisplay,
} from "@/lib/takeoff/identical-symbols-display";

import {
  identicalSymbolsBackdropName, identicalSymbolsColorName, identicalSymbolsDisplayWords, identicalSymbolsIntensityName,
} from "./identicalSymbolsWords";
import styles from "./IdenticalSymbols.module.css";

/**
 * The member's display of « Symboles identiques » on this device (identical-symbols-display.ts), and how to change it.
 * Read on the server and at hydration as the default: the plan is never drawn before the page is live.
 */
export function useIdenticalSymbolsDisplay() {
  const user = useOptionalUserContext();
  const key = identicalSymbolsDisplayKey({ tenantId: user?.tenantId, userId: user?.profile?.id });
  const display = useSyncExternalStore(subscribeIdenticalSymbolsDisplay, () => readIdenticalSymbolsDisplay(key),
    () => IDENTICAL_SYMBOLS_DISPLAY_DEFAULT);
  const change = useCallback((part: Partial<IdenticalSymbolsDisplay>) =>
    writeIdenticalSymbolsDisplay(key, { ...readIdenticalSymbolsDisplay(key), ...part }), [key]);
  const reset = useCallback(() => resetIdenticalSymbolsDisplay(key), [key]);
  return { display, change, reset };
}

/**
 * « Affichage », in the identical symbols' bar: the backdrop, the colour and the intensity, each change seen at once on
 * the plan behind the panel. Every choice is a row of radios (one tab stop, arrows between them), touch-sized on a coarse
 * pointer.
 */
export function IdenticalSymbolsDisplayPicker({ display, change, reset }: ReturnType<typeof useIdenticalSymbolsDisplay>) {
  const id = useId();
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="md" />} className={styles.displayTrigger}
        data-testid="symboles-identiques-affichage">
        <SlidersHorizontal className="size-4" aria-hidden="true" />
        {identicalSymbolsDisplayWords.open()}
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={8} className={styles.displayPanel}>
        <PopoverTitle className="sr-only">{identicalSymbolsDisplayWords.title()}</PopoverTitle>
        <p id={`${id}-backdrop`} className={styles.displayHeading}>{identicalSymbolsDisplayWords.backdrop()}</p>
        <SegmentedControl aria-labelledby={`${id}-backdrop`} value={display.backdrop} className={styles.choices}
          onValueChange={(value) => { if (value) change({ backdrop: value as IdenticalSymbolsDisplay["backdrop"] }); }}>
          <SegmentedControlIndicator className={styles.choiceIndicator} />
          {IDENTICAL_SYMBOLS_BACKDROPS.map((backdrop) => (
            <SegmentedControlItem key={backdrop} value={backdrop} className={styles.choice}>
              <span aria-hidden="true" className={styles.backdropSample} data-backdrop={backdrop} />
              {identicalSymbolsBackdropName[backdrop]()}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <p className={styles.displayHeading}>
          <span id={`${id}-color`}>{identicalSymbolsDisplayWords.color()}</span>
          <span className={styles.displayValue}>{identicalSymbolsColorName[display.color]()}</span>
        </p>
        <SegmentedControl aria-labelledby={`${id}-color`} value={display.color} className={styles.swatches}
          onValueChange={(value) => { if (value) change({ color: value as IdenticalSymbolsDisplay["color"] }); }}>
          {IDENTICAL_SYMBOLS_COLORS.map((color) => (
            <SegmentedControlItem key={color} value={color} className={styles.swatch} aria-label={identicalSymbolsColorName[color]()}>
              <span aria-hidden="true" style={{ background: IDENTICAL_SYMBOLS_COLOR_TOKENS[color] }} />
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <p id={`${id}-intensity`} className={styles.displayHeading}>{identicalSymbolsDisplayWords.intensity()}</p>
        <SegmentedControl aria-labelledby={`${id}-intensity`} value={display.intensity} className={styles.choices}
          onValueChange={(value) => { if (value) change({ intensity: value as IdenticalSymbolsDisplay["intensity"] }); }}>
          <SegmentedControlIndicator className={styles.choiceIndicator} />
          {IDENTICAL_SYMBOLS_INTENSITIES.map((intensity) => (
            <SegmentedControlItem key={intensity} value={intensity} className={styles.choice}>
              {identicalSymbolsIntensityName[intensity]()}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <div className={styles.displayFoot}>
          <span>{identicalSymbolsDisplayWords.kept()}</span>
          {/* Never disabled: a press keeps the focus in the panel, so Escape still closes only the panel. */}
          <Button variant="ghost" size="sm" onClick={reset} className={styles.displayReset}>
            {identicalSymbolsDisplayWords.reset()}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
