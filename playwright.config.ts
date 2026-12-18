import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const baseURL = process.env.ARENA_TEST_URL ?? "http://127.0.0.1:5173";
const chrome = existsSync("/Applications/Google Chrome.app") ? "chrome" : undefined;
const browserName = process.env.PLAYWRIGHT_BROWSER ?? "chromium";
if (browserName !== "chromium" && browserName !== "webkit" && browserName !== "firefox")
  throw new Error("PLAYWRIGHT_BROWSER must be chromium, webkit or firefox.");

export default defineConfig({
  testDir:"./test",
  testMatch:"**/*.spec.ts",
  fullyParallel:true,
  workers:2,
  timeout:45_000,
  expect:{timeout:9_000},
  reporter:"list",
  use:{
    baseURL, browserName, channel:browserName === "chromium" ? process.env.PLAYWRIGHT_CHANNEL || chrome : undefined,
    viewport:{width:1280,height:720}, reducedMotion:"reduce",
    actionTimeout:10_000, screenshot:"only-on-failure",
  },
  webServer:process.env.ARENA_TEST_URL ? undefined : {
    command:"npm run dev", url:baseURL, reuseExistingServer:!process.env.CI, timeout:30_000,
  },
});
