"use client";

import dynamic from "next/dynamic";

// These screens share one route but never render together. Keep server
// rendering and let the requested screen bring in its own client code.
export const AffaireQuantityReview = dynamic(() =>
  import("@/components/takeoff/AffaireQuantityReview").then(module => module.AffaireQuantityReview)
);

export { TakeoffItemDetailScreen } from "@/components/takeoff/item-detail/ItemDetailScreenEntry";

export const ObjectReadingScreen = dynamic(() =>
  import("@/components/takeoff/object-reading/ObjectReadingScreen").then(module => module.ObjectReadingScreen)
);

// The overview also lives inside the dossier. Opening an individual item
// or a document needs neither the measurement table nor launch tracking.
export const TakeoffActivityCenter = dynamic(() => import("@/components/takeoff/TakeoffActivityCenter"));

export const PlanSheetItemsLink = dynamic(() =>
  import("@/components/takeoff/TakeoffPlanSheet").then(module => module.PlanSheetItemsLink)
);

export const TakeoffPlanSheet = dynamic(() =>
  import("@/components/takeoff/TakeoffPlanSheet").then(module => module.TakeoffPlanSheet)
);

export const TakeoffItemTable = dynamic(() =>
  import("@/components/takeoff/item-table/TakeoffItemTable").then(module => module.TakeoffItemTable)
);

export const ModelCheckButton = dynamic(() =>
  import("@/components/takeoff/model-check/ModelCheckButton").then(module => module.ModelCheckButton)
);
