// The owned Critical desktop and Calc journeys exercise identical browser options in CI.
export function armyDesktopProfile(webmcp = false) {
  return { browser: /** @type {const} */ ("chromium"), viewport: { width: 1280, height: 800 }, webmcp };
}
