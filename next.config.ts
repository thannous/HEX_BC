import type { NextConfig } from "next";

import { resolveDevelopmentOrigins } from "./src/lib/development-origins";

import { AFFAIRE_INTAKE_MAX_MULTIPART_BODY_BYTES } from "./src/lib/affaires/intake-limits";

// The local production build (docs/testing/development-https.md) bakes the MergeOne local opt-in into its bundles
// (src/lib/local-runtime.ts). A Vercel, CI or TesterArmy build must never carry it, even from a leaked variable.
const ci = process.env.CI?.trim().toLowerCase();
if (process.env.NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME === "1" &&
  (process.env.VERCEL || process.env.VERCEL_ENV || process.env.E2E_ARMY === "1" || (ci && ci !== "0" && ci !== "false"))) {
  throw new Error("NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME is reserved to the local production build, outside Vercel, CI and TesterArmy.");
}
const localProductionBuild = process.env.NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME === "1" && process.env.NODE_ENV !== "development";
// The ChatGPT journeys serve their own local production build (scripts/tester-army/local-runtime-build.mjs): it must
// never replace the one a developer serves from the same checkout.
const localBuildDirectory = process.env.MERGEONE_LOCAL_BUILD_OWNER === "tester-army" ? ".build/tester-army/local" : ".build/local";

const armyDevServer = process.env.E2E_ARMY === "1" && process.env.NODE_ENV === "development"
  ? process.env.E2E_ARMY_DEV_SERVER_ID : undefined;
if (armyDevServer && !/^[a-z0-9-]{1,64}$/.test(armyDevServer)) throw new Error("Invalid Army development server ID.");

// These directories hold run-time state and test evidence. Even local builds
// must not treat a developer's files as deployment inputs.
const LOCAL_FILES = ["./.private/**", "./.e2e/**", "./outputs/**", "./.env*", "./e2e/.auth*", "./e2e/.auth/**"];

const PDF_READER_ASSETS = [
  "./node_modules/pdfjs-dist/cmaps/**",
  "./node_modules/pdfjs-dist/standard_fonts/**",
  "./node_modules/pdfjs-dist/wasm/**",
  "./node_modules/pdfjs-dist/iccs/**",
];

// Separate Node processes load these outside Next's import graph. Keep the
// readers with the routes that can start them, including shared server actions.
const PDF_READERS = [
  ...PDF_READER_ASSETS,
  // The vector extraction (src/lib/takeoff/vectors/extraction.ts): its own files, run by Node as they are, and PDFium's
  // WebAssembly build with the licences that travel with it (MIT for the package, PDFium's and its parts' in the notices).
  "./src/lib/takeoff/vectors/extraction-child/*.mjs",
  "./src/lib/takeoff/vectors/glyph-index-shows.mjs",
  "./node_modules/@hyzyla/pdfium/{package.json,LICENSE.md,THIRD_PARTY_NOTICES.md}",
  "./node_modules/@hyzyla/pdfium/dist/{index.esm.js,pdfium.wasm}",
  "./node_modules/pdfjs-dist/legacy/build/pdf.mjs",
  "./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
  "./node_modules/@napi-rs/canvas/**",
  "./node_modules/@napi-rs/canvas-*/**",
];
const DOCUMENT_READERS = [
  ...PDF_READERS,
  "./node_modules/word-extractor/**",
  "./node_modules/saxes/**",
  "./node_modules/xmlchars/**",
  "./node_modules/yauzl/**",
  "./node_modules/fd-slicer/**",
  "./node_modules/pend/**",
  "./node_modules/buffer-crc32/**",
];

// What the label locator's OCR child process loads at run time (models from public/, served apart from the functions).
const LABEL_OCR_RUNTIME_FILES = [
  "./src/lib/takeoff/count-mark-label-ocr-child.mjs",
  "./public/assets/dpgf-ocr/ppocrv5-latin-v1/*",
  "./node_modules/onnxruntime-web/package.json",
  "./node_modules/onnxruntime-web/dist/ort.node.min.mjs",
  "./node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
  "./node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
  "./node_modules/onnxruntime-common/**/*.{js,mjs,json}",
  "./node_modules/ppu-paddle-ocr/**/*.{js,json}",
  "./node_modules/ppu-ocv/**/*.{js,json}",
];

// The development journeys' `next dev` (Tester Army): a route compiled once stays compiled for the whole campaign.
// `next dev` disposes a route 60 s after its last request (onDemandEntries.maxInactiveAge) and compiles it again on the next
// one; while webpack compiles, every request of a route it rebuilds waits, the page's own included. A long journey thus
// met cold compiles of routes it had already used (4 to 8 s each in CI), several in a row behind one gesture: TKFIND01's
// measure dialog after « Ajouter 3 postes au métré » (run 48168344591) waited on the plan, selection and preview routes.
const ARMY_DEVELOPMENT_KEEPS_ROUTES_MS = 60 * 60 * 1000;
const armyDevelopment = process.env.E2E_ARMY === "1" && process.env.NODE_ENV === "development";

const nextConfig: NextConfig = {
  agentRules: false,
  // Always inlined, empty without the opt-in: a build never reads it from the server's environment, and the local
  // workers' imports in src/instrumentation.ts fall out of every other build.
  env: { NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME: process.env.NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME ?? "" },
  // Keep development resources available on this machine and explicitly configured domains.
  ...(process.env.NODE_ENV === "development" ? { allowedDevOrigins: resolveDevelopmentOrigins() } : {}),
  ...(armyDevelopment ? { onDemandEntries: { maxInactiveAge: ARMY_DEVELOPMENT_KEEPS_ROUTES_MS } } : {}),
  // `next dev`'s badge sits in a corner of the screen, and every corner of the shell holds a control (the fold of the
  // left columns and the wordmark bottom-left, the bottom bar's « Menu » under 64rem, page actions at the top). Errors
  // still open Next's overlay; only the idle badge goes.
  devIndicators: false,
  experimental: {
    agentUpgrade: false,
    // The journey owns this dist directory. Turbopack can evict compiled modules here under memory pressure.
    ...(armyDevServer ? { turbopackFileSystemCacheForDev: true, turbopackMemoryEviction: "auto" as const } : {}),
    proxyClientMaxBodySize: AFFAIRE_INTAKE_MAX_MULTIPART_BODY_BYTES,
    optimizePackageImports: [
      "lucide-react",
      "@dnd-kit/core",
      "@dnd-kit/sortable",
      "motion",
    ],
  },
  // The server-side spreadsheet parser runs in a Node worker. Keep these
  // packages external so their runtime files can be traced for that worker.
  serverExternalPackages: ["xlsx", "exceljs", "word-extractor"],
  logging: {
    // OAuth callback query parameters include a short-lived authorization code.
    incomingRequests: { ignore: [/^\/auth\/chatgpt\/callback(?:\?|$)/] },
  },
  // The required CI production build checks Next.js types and the packaged runtimes.
  // Vercel can compile the deployment without starting the memory-heavy TypeScript checker again.
  typescript: {
    ignoreBuildErrors: process.env.MERGEONE_SKIP_BUILD_TYPECHECK === "1",
    ...(process.env.E2E_ARMY === "1"
      ? { tsconfigPath: `.build/tester-army/tsconfig${armyDevServer ? `-${armyDevServer}` : ""}.json` }
      : {}),
    // Its launcher writes this file; the build's route types stay out of the repository's tsconfig.json.
    ...(localProductionBuild ? { tsconfigPath: `${localBuildDirectory}/tsconfig.json` } : {}),
  },
  ...(process.env.E2E_ARMY === "1"
    ? { distDir: `.build/tester-army/next${armyDevServer ? `-${armyDevServer}` : ""}` }
    : {}),
  // The local production build has its own directory: another `next build` of the checkout (npm run build,
  // verify:pr) cleans .next, which would pull the files from under a running local server.
  ...(localProductionBuild ? { distDir: `${localBuildDirectory}/next` } : {}),
  outputFileTracingExcludes: {
    "next-server": LOCAL_FILES,
    "/**": [
      ...LOCAL_FILES,
      // Server readers use the legacy library and its worker. No viewer,
      // embedded JS sandbox or second copy of the legacy worker runs there.
      "./node_modules/pdfjs-dist/{legacy/,}{web,image_decoders}/**",
      "./node_modules/pdfjs-dist/{legacy/,}build/pdf.{sandbox*,renderer*,min}.mjs",
      "./node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs",
    ],
    // The browser uses its own bundled minified worker. Node APIs use
    // legacy/build/pdf.worker.mjs, never the modern browser worker.
    "/api/**": ["./node_modules/pdfjs-dist/build/pdf.worker.mjs"],
    // Dynamic file names would otherwise pull in every build of the viewer.
    "/assets/pdfjs/*/*": ["./node_modules/pdfjs-dist/{legacy,build,web,image_decoders}/**"],
  },
  outputFileTracingIncludes: {
    // PDFKit's ESM entry loads standard fonts through createRequire. Next traces
    // the ESM font exports, but the deployed renderer needs these CJS modules.
    // Server pages also load the renderer through shared estimate actions.
    "/**": ["./node_modules/pdfkit/js/standard-fonts/**/*.cjs"],
    "/dashboard/**": DOCUMENT_READERS,
    "/api/admin/takeoff/**": PDF_READERS,
    "/api/affaires/*/hub/**": PDF_READERS,
    "/api/affaires/*/intake/**": DOCUMENT_READERS,
    "/api/affaires/*/takeoff/{count-marks,hand-analyses,item-detail,item-list/templates,items,object-book,object-readings,reperage,sheet-looks}/**": DOCUMENT_READERS,
    "/api/assistant/**": DOCUMENT_READERS,
    "/api/google-drive/oauth/callback": DOCUMENT_READERS,
    "/api/imports": PDF_READERS,
    "/api/imports/**": PDF_READERS,
    "/api/internal/workflows/**": DOCUMENT_READERS,
    "/api/takeoff/{activity-center,plan-sets}/**": DOCUMENT_READERS,
    "/api/takeoff/jobs/*/{dpgf-compare,risk-alerts,risk-radar}/**": PDF_READERS,
    "/api/takeoff/jobs/*/{drawing-checks,item-send,plan-locations,resubmit,room-outlines,surface-deductions,vector-pages,vector-plans}/**": DOCUMENT_READERS,
    "/assets/pdfjs/*/*": PDF_READER_ASSETS,
    // The DWG converter loads LibreDWG's WebAssembly build in a separate Node process (src/lib/cad/dwg-conversion-server.ts).
    "/api/affaires/*/intake/files/*/drawing": [
      "./node_modules/@mlightcad/libredwg-web/package.json",
      "./node_modules/@mlightcad/libredwg-web/dist/libredwg-web.umd.cjs",
      // The module that reads a DWG of the R13, R14 or 2000 format into objects.
      "./node_modules/@mlightcad/libredwg-web/dist/libredwg-web.js",
      "./node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.js",
      "./node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm",
    ],
    // The label locator reads the labels printed in a plan's raster images in separate Node processes
    // (src/lib/takeoff/count-mark-label-ocr-server.ts): the OCR on onnxruntime's WebAssembly backend and its models. A
    // reading's job also locates, but only on its creator's Mac (assertLocalTakeoffExecutionHost), never in a function.
    "/api/affaires/*/takeoff/count-marks/locate": LABEL_OCR_RUNTIME_FILES,
    "/api/docs/swagger-ui/*": [
      "./node_modules/swagger-ui-dist/swagger-ui.css",
      "./node_modules/swagger-ui-dist/swagger-ui-bundle.js",
    ],
    "/api/estimates/*/source-review/**": [
      "./node_modules/pdf-lib/dist/pdf-lib.min.js",
    ],
    "/api/takeoff/jobs": [
      "./node_modules/pdf-lib/dist/pdf-lib.min.js",
    ],
  },
  async redirects() {
    return [
      {
        source: "/dashboard/estimates",
        destination: "/dashboard/affaires",
        permanent: false,
      },
      {
        source: "/dashboard/estimates/dashboard",
        destination: "/dashboard/analytics",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
