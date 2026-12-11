export const BUSINESS_DOCUMENT_THEME = {
  colors: {
    brandBlue: "#0a3d62",
    /** Fond des sections de niveau 2 du devis commercial, texte en `brandBlue`. */
    brandBlueLight: "#dce8f3",
    brandOrange: "#d97706",
    ink: "#182235",
    muted: "#64748b",
    border: "#cbd5e1",
    surface: "#f8fafc",
    surfaceStrong: "#e2e8f0",
    white: "#ffffff",
  },
  page: {
    widthMm: 210,
    heightMm: 297,
    sidePaddingPt: 36,
    topPaddingPt: 30,
    bottomPaddingPt: 48,
  },
} as const;

// Frozen with purchase order preset version 1, including reprints.
export const PURCHASE_ORDER_PALETTE_V1 = {
  classic: { ink: "#1d395f", accent: "#b95106" },
  compact: { ink: "#234b51", accent: "#93601c" },
} as const;
