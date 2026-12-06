import { defineConfig, devices } from "@playwright/test";

const PORT = 3200;
export const E2E_PASSWORD = "e2e-admin-password";
export const E2E_STUDENT = { username: "e2e-student", password: "student-pass" };
export const E2E_LOCKED_STUDENT = { username: "e2e-locked", password: "locked-pass" };

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // Seed a throwaway database, then start the app against it.
    command: `tsx tests/e2e/seed.ts && next dev --port ${PORT}`,
    url: `http://localhost:${PORT}/admin/login`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      PGLITE_DIR: ".data/e2e/pglite",
      ASSETS_DIR: ".data/e2e/assets",
      ADMIN_PASSWORD: E2E_PASSWORD,
      AUTH_SECRET: "e2e-secret-e2e-secret-e2e-secret-e2e-secret",
    },
  },
});
