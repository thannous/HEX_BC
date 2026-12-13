"use client";

import dynamic from "next/dynamic";

// The initial form works without the PDF overlay and pricing editor.
// Keep server rendering for an existing selection and for direct links.
export const ProjectPlanComparison = dynamic(() =>
  import("@/components/affaires/ProjectPlanComparison").then(module => module.ProjectPlanComparison)
);
