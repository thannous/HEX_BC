const PRODUCTION_WORKSPACE_ROUTE_PATTERNS = [
  /^\/dashboard\/estimates\/[^/]+\/edit(?:\/|$)/,
  /^\/dashboard\/estimates\/[^/]+\/takeoff(?:\/|$)/,
  // The affaire's métrés page is an ordinary journey page; its review stays a workspace.
  /^\/dashboard\/affaires\/[^/]+\/takeoff\/[^/]+/,
];

export function isProductionWorkspaceRoute(pathname: string): boolean {
  return PRODUCTION_WORKSPACE_ROUTE_PATTERNS.some((pattern) =>
    pattern.test(pathname)
  );
}

// Technical tool screens (TI-658 « mise en page outil »): the takeoff lab and the
// screens TI-662 adds under it, and the targeted review of a takeoff job (TI-664).
// Full height between the shell bars, without page margins; only
// their own panels scroll.
const TOOL_WORKSPACE_ROUTE_PATTERNS = [
  /^\/dashboard\/admin\/takeoff\/lab(?:\/|$)/,
  /^\/dashboard\/affaires\/[^/]+\/takeoff\/[^/]+\/review\/targeted(?:\/|$)/,
];

// Screens that carry their own section navigation (the estimate's): the shell gives them no sidebar, so two lists of
// sections never stand side by side. The affaire hands its sections to the sidebar (page-navigation.tsx).
const OWN_NAVIGATION_ROUTE_PATTERNS = [
  /^\/dashboard\/estimates\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/|$)/i,
];

// The affaire's takeoff page and the review workspaces under it hold the plan viewer at the screen's full width and
// height: from 64rem the shell's left columns (the rail and the affaire's sidebar) start folded there, as on a tool or
// production screen, and the affaire's row of sections stays out of the page. The sections stay one press away: the
// fold at the status band's start brings the columns back; under 64rem they are in the bottom bar's « Menu ».
const PLAN_VIEWER_ROUTE_PATTERNS = [
  /^\/dashboard\/affaires\/[^/]+\/takeoff(?:\/|$)/,
];

export function isPlanViewerRoute(pathname: string): boolean {
  return PLAN_VIEWER_ROUTE_PATTERNS.some((pattern) => pattern.test(pathname));
}

export function hasOwnNavigationRoute(pathname: string): boolean {
  return OWN_NAVIGATION_ROUTE_PATTERNS.some((pattern) => pattern.test(pathname));
}

export function isToolWorkspaceRoute(pathname: string): boolean {
  return TOOL_WORKSPACE_ROUTE_PATTERNS.some((pattern) => pattern.test(pathname));
}
