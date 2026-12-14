import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const base = process.env.DEMO_URL ?? "http://localhost:4400";
const outDir = "demo";
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: outDir, size: { width: 1440, height: 900 } },
});
const page = await context.newPage();
const video = page.video();

await page.goto(base, { waitUntil: "domcontentloaded" });
await page.waitForSelector(".replay", { timeout: 20_000 });
await page.waitForTimeout(1600);

assert.ok((await page.locator(".step-node").count()) >= 6);
await page.getByRole("button", { name: "Trace impact" }).click();
await page.waitForTimeout(3200);

await page.locator(".react-flow__node").nth(2).click();
await page.waitForSelector(".evidence", { timeout: 5000 });
await page.waitForTimeout(1800);
await page.getByRole("button", { name: "Close source panel" }).click();

await page.getByRole("button", { name: "Compare results" }).click();
await page.waitForSelector(".compare", { timeout: 5000 });
await page.waitForTimeout(2400);
await page.getByRole("button", { name: "Close comparison" }).click();

await page.getByRole("button", { name: "Show full architecture" }).click();
await page.waitForTimeout(2200);
await page.getByRole("button", { name: "Back to impact path" }).click();
await page.waitForTimeout(800);
await page.getByRole("button", { name: "Reset" }).click();
await page.waitForTimeout(1000);

await page.close();
if (!video) throw new Error("no video recorded");
await video.saveAs(`${outDir}/chaosmap-ui-demo.webm`);
await context.close();
await browser.close();
console.log(`saved ${outDir}/chaosmap-ui-demo.webm`);
