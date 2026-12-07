import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  // Native / WASM packages are loaded with Node's require instead of being bundled.
  serverExternalPackages: ["@electric-sql/pglite", "mupdf", "sharp"],
  // The server's file trace sweeps in the whole working directory (the drizzle migrator used for
  // local PGlite reads a runtime path, so the tracer cannot narrow it down). Keep out of the build:
  // - local data (PGlite DB, rendered scans, import drafts): copyrighted and never shipped;
  // - source and tooling: the server runs the compiled output, so none of it is needed at runtime.
  outputFileTracingExcludes: {
    "*": [
      ".data/**",
      "materials/**",
      "test-results/**",
      "playwright-report/**",
      "src/**",
      "scripts/**",
      "tests/**",
      "docs/**",
      "deploy/**",
      ".github/**",
      ".githooks/**",
      "*.md",
      "Dockerfile",
      ".dockerignore",
      "*.config.*",
      "pnpm-*.yaml",
    ],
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
