"use client";

import dynamic from "next/dynamic";

// These screens share one route but never render together. Keep server
// rendering and let the requested screen bring in its own client code.
export const AffaireQuantityReview = dynamic(() =>
  import("@/components/takeoff/AffaireQuantityReview").then(module => module.AffaireQuantityReview)
);

export const TakeoffItemDetailScreen = dynamic(() =>
  import("@/components/takeoff/item-detail/TakeoffItemDetailScreen").then(module => module.TakeoffItemDetailScreen)
);
