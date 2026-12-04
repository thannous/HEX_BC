import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Teach tailwind-merge the theme's custom utilities, otherwise it treats `text-micro` as a
// colour (and drops it next to `text-muted-foreground`), never dedupes `rounded-control`, and
// keeps both `p-card` and a caller's `p-0`.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      spacing: ["card", "cell-x", "cell-y", "cell-edge", "section-x", "section-y", "page"],
    },
    classGroups: {
      "font-size": [{ text: ["micro"] }],
      rounded: [{ rounded: ["tag", "control", "card"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
