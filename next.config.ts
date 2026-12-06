import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  // Native / WASM packages are loaded with Node's require instead of being bundled.
  serverExternalPackages: ["@electric-sql/pglite", "mupdf", "sharp"],
  // Local data (PGlite DB, rendered scans, import drafts) must never be shipped in the build.
  outputFileTracingExcludes: {
    "*": [".data/**", "materials/**", "test-results/**", "playwright-report/**"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
