/**
 * `pnpm demo`: start the app on a throwaway database filled with synthetic data, so the
 * whole student and admin flow can be tried without importing any paper.
 *
 * Everything lives in .data/demo and is recreated on every start; your real data in
 * .data/pglite is never touched. Set PORT to change the port (default 3000).
 */
import { spawn, spawnSync } from "node:child_process";

const port = process.env.PORT ?? "3000";
const ADMIN_PASSWORD = "demo-admin";
const STUDENT = { username: "e2e-student", password: "student-pass" };

const env: NodeJS.ProcessEnv = {
  ...process.env,
  PGLITE_DIR: ".data/demo/pglite",
  ASSETS_DIR: ".data/demo/assets",
  ADMIN_PASSWORD,
  AUTH_SECRET: "demo-secret-demo-secret-demo-secret-demo-secret",
  // An empty value keeps both this script and .env.local from pointing the demo at a real Postgres.
  DATABASE_URL: "",
  PORT: port,
};

const seed = spawnSync("pnpm", ["exec", "tsx", "tests/e2e/seed.ts"], { stdio: "inherit", env });
if (seed.status !== 0) process.exit(seed.status ?? 1);

console.log(`
Demo data ready (reset on every start).

  Student   http://localhost:${port}/login        ${STUDENT.username} / ${STUDENT.password}
  Admin     http://localhost:${port}/admin/login  ${ADMIN_PASSWORD}

Starting the dev server… press Ctrl+C to stop.
`);

const server = spawn("pnpm", ["exec", "next", "dev", "--port", port], { stdio: "inherit", env });
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => server.kill(sig));
server.on("exit", (code) => process.exit(code ?? 0));
