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

// Screens that carry their own section navigation (the affaire's, the estimate's): the shell's sidebar starts
// closed there, so two lists of sections never stand side by side.
const OWN_NAVIGATION_ROUTE_PATTERNS = [
  /^\/dashboard\/affaires\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/|$)/i,
  /^\/dashboard\/estimates\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/|$)/i,
];

export function hasOwnNavigationRoute(pathname: string): boolean {
  return OWN_NAVIGATION_ROUTE_PATTERNS.some((pattern) => pattern.test(pathname));
}

export function isToolWorkspaceRoute(pathname: string): boolean {
  return TOOL_WORKSPACE_ROUTE_PATTERNS.some((pattern) => pattern.test(pathname));
}
