import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";

import { config } from "@/proxy";

describe("import body admission at the HTTP entry point", () => {
  it.each(["/api/imports", "/api/imports/", "/api/imports?project_id=any",
    "/api/imports/tabular-pdf/review", "/api/imports/tabular-pdf/review-file"])(
    "leaves the original request stream to the handler at %s", (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
    });

  it.each(["/api/imports-extra", "/api/imports/tabular-pdf/review-file-other", "/dashboard/affaires", "/login"])(
    "preserves session middleware at %s", (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    });
});

describe("public files", () => {
  it.each(["/file.svg", "/logo-hydro-express.jpg", "/exemple-dpgf.xlsx", "/templates/hex-bc-produits-tarifs-v3.xlsx"])(
    "are served without the session proxy at %s", (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
    });

  it.each(["/", "/dashboard/affaires/x.svg", "/api/docs/swagger-ui/swagger-ui.css", "/api/affaires/analysis-progress"])(
    "do not hide a page or API route from the session proxy at %s", (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    });
});
