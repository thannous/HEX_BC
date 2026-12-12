"use client";

import dynamic from "next/dynamic";

// These screens share one route but never render together. Keep server
// rendering and let the requested screen bring in its own client code.
export const AffaireHub = dynamic(() =>
  import("@/components/affaires/AffaireHub").then(module => module.AffaireHub)
);

export const AffaireDocumentPage = dynamic(() =>
  import("@/components/affaires/AffaireDocumentPage").then(module => module.AffaireDocumentPage)
);
