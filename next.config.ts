import type { NextConfig } from "next";

import { resolveDevelopmentOrigins } from "./src/lib/development-origins";

import { AFFAIRE_INTAKE_MAX_MULTIPART_BODY_BYTES } from "./src/lib/affaires/intake-limits";

const armyDevServer = process.env.E2E_ARMY === "1" && process.env.NODE_ENV === "development"
  ? process.env.E2E_ARMY_DEV_SERVER_ID : undefined;
if (armyDevServer && !/^[a-z0-9-]{1,64}$/.test(armyDevServer)) throw new Error("Invalid Army development server ID.");

const WORD_RUNTIME_TRACING_INCLUDES = [
  // The isolated Word reader resolves these runtime files from Node, outside the bundle.
  "./node_modules/word-extractor/**",
  "./node_modules/saxes/**",
  "./node_modules/xmlchars/**",
  "./node_modules/yauzl/**",
  "./node_modules/fd-slicer/**",
  "./node_modules/pend/**",
  "./node_modules/buffer-crc32/**",
];

const PDFJS_CANVAS_TRACING_INCLUDES = [
  // The autonomous classifier and takeoff renderers load PDF.js/native canvas in a separate Node process.
  "./node_modules/pdfjs-dist/legacy/build/*.mjs",
  "./node_modules/pdfjs-dist/standard_fonts/**",
  "./node_modules/pdfjs-dist/cmaps/**",
  "./node_modules/pdfjs-dist/wasm/**",
  "./node_modules/pdfjs-dist/iccs/**",
  "./node_modules/@napi-rs/canvas/**",
  "./node_modules/@napi-rs/canvas-*/**",
];

const nextConfig: NextConfig = {
  // Keep development resources available on this machine and explicitly configured domains.
  ...(process.env.NODE_ENV === "development" ? { allowedDevOrigins: resolveDevelopmentOrigins() } : {}),
  experimental: {
    proxyClientMaxBodySize: AFFAIRE_INTAKE_MAX_MULTIPART_BODY_BYTES,
    optimizePackageImports: [
      "lucide-react",
      "@base-ui/react",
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
  },
  ...(process.env.E2E_ARMY === "1"
    ? { distDir: `.build/tester-army/next${armyDevServer ? `-${armyDevServer}` : ""}` }
    : {}),
  // A journey's own development server (e2e/army/local/chatgpt-server-support.ts) lives for one journey file and keeps
  // every route it compiled, as a production build would. Next disposes a route idle for 60 s by default: on a slow
  // runner, the tests of a chatgpt-local journey file outlast that, so the login, estimate and takeoff routes compiled again
  // test after test until the heap passed Next's 80 % restart threshold in the middle of PRX02.
  // That server deletes its distDir when its file ends: no later server reuses webpack's persistent cache. It still wrote
  // one: whenever the compiler paused, every compiled module went into a gzip pack (1.7 GiB in 19 s on a workstation),
  // and the next compile read the pack back. On a CI runner, those writes and reads stopped the server for 16 to 27 s in
  // INTWORD01 (TI-724). Next's own memory cache of development compiles stays, and the resolvers, whose cache webpack
  // derives from `cache`, keep theirs in it. Only a restart of this server, which the pack would have spared, now
  // compiles its routes again.
  // Nor does that server carry Next's eval-source-map: each module of every chunk then holds its whole source map,
  // inline in base64, so its server chunks reach 10 to 85 MB. The server kept their text twice over, as the source of
  // the scripts it loaded and in webpack's cached sources, and reached 6 to 7 GiB in every critical shard, two such
  // servers 9.2 GiB at once on shard 3/7 before the kernel killed both (issue #742). Without it, the same compiles
  // held 2.4 GB instead of 4.7 GB in V8 on a workstation. No journey reads a source map; only stack traces of this
  // server's errors lose their original lines.
  ...(armyDevServer ? {
    onDemandEntries: { maxInactiveAge: 24 * 60 * 60 * 1000 },
    webpack: (config: { cache?: unknown; resolve?: object; resolveLoader?: object; plugins?: object[] }, { dev }: { dev: boolean }) => {
      if (!dev) return config;
      config.cache = false;
      config.resolve = { ...config.resolve, cache: true };
      config.resolveLoader = { ...config.resolveLoader, cache: true };
      const plugins = config.plugins ?? [];
      config.plugins = plugins.filter(plugin => plugin?.constructor.name !== "EvalSourceMapDevToolPlugin");
      if (config.plugins.length === plugins.length) {
        throw new Error("Next's eval-source-map plugin was not found: check the journey development server's memory (issue #742).");
      }
      return config;
    },
  } : {}),
  outputFileTracingIncludes: {
    // PDFKit's ESM entry loads standard fonts through createRequire. Next traces
    // the ESM font exports, but the deployed renderer needs these CJS modules.
    // Server pages also load the renderer through shared estimate actions.
    "/**": [
      "./node_modules/pdfkit/js/standard-fonts/**/*.cjs",
    ],
    // Scope heavy Word and PDF.js/native-canvas tracing to the routes that actually execute them
    // so unrelated serverless routes do not bundle ~30+ MB of native/font/WASM assets on cold start.
    "/api/affaires/*/intake": [
      ...WORD_RUNTIME_TRACING_INCLUDES,
      ...PDFJS_CANVAS_TRACING_INCLUDES,
    ],
    "/api/affaires/*/intake/**": [
      ...WORD_RUNTIME_TRACING_INCLUDES,
      ...PDFJS_CANVAS_TRACING_INCLUDES,
    ],
    "/api/google-drive/oauth/callback": [
      ...WORD_RUNTIME_TRACING_INCLUDES,
      ...PDFJS_CANVAS_TRACING_INCLUDES,
    ],
    "/dashboard/affaires/**": [
      ...WORD_RUNTIME_TRACING_INCLUDES,
      ...PDFJS_CANVAS_TRACING_INCLUDES,
    ],
    "/api/affaires/*/takeoff/**": PDFJS_CANVAS_TRACING_INCLUDES,
    "/api/takeoff/**": PDFJS_CANVAS_TRACING_INCLUDES,
    "/api/internal/takeoff/**": PDFJS_CANVAS_TRACING_INCLUDES,
    "/api/admin/takeoff/**": PDFJS_CANVAS_TRACING_INCLUDES,
    "/dashboard/admin/takeoff/**": PDFJS_CANVAS_TRACING_INCLUDES,
    // The DWG converter loads LibreDWG's WebAssembly build in a separate Node process (src/lib/cad/dwg-conversion-server.ts).
    "/api/affaires/*/intake/files/*/drawing": [
      "./node_modules/@mlightcad/libredwg-web/package.json",
      "./node_modules/@mlightcad/libredwg-web/dist/libredwg-web.umd.cjs",
      // The module that reads a DWG of the R13, R14 or 2000 format into objects.
      "./node_modules/@mlightcad/libredwg-web/dist/libredwg-web.js",
      "./node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.js",
      "./node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm",
    ],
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
    "/api/imports": [
      "./node_modules/pdfjs-dist/legacy/build/pdf.mjs",
      "./node_modules/pdfjs-dist/standard_fonts/**",
    ],
    "/api/imports/**": [
      "./node_modules/pdfjs-dist/legacy/build/pdf.mjs",
      "./node_modules/pdfjs-dist/standard_fonts/**",
    ],
    "/assets/pdfjs/*/*": [
      "./node_modules/pdfjs-dist/cmaps/**",
      "./node_modules/pdfjs-dist/standard_fonts/**",
      "./node_modules/pdfjs-dist/wasm/**",
      "./node_modules/pdfjs-dist/iccs/**",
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
