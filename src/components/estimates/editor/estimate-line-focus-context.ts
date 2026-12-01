"use client";

import { createContext, type RefObject } from "react";

/** The grid installs its existing showLine handler here when it is mounted. */
export const EstimateLineFocusContext = createContext<RefObject<((itemId: string) => boolean) | null> | null>(null);
