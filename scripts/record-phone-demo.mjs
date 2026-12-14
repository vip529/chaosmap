import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const url = pathToFileURL(resolve("docs/demo.html")).href;
const outDir = "demo";

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  recordVideo: { dir: outDir, size: { width: 390, height: 844 } },
});
const page = await context.newPage();
const video = page.video();

await page.goto(url, { waitUntil: "load" });
await page.waitForSelector("h1");
const title = await page.locator("h1").innerText();
if (!title.includes("ChaosMap")) throw new Error("demo page did not render");
const captions = await page.locator("section h2").count();
if (captions < 6) throw new Error(`expected at least 6 caption sections, got ${captions}`);

await page.waitForTimeout(1400);
const height = await page.evaluate(() => document.body.scrollHeight);
const steps = Math.ceil(height / 620);
for (let step = 1; step <= steps; step += 1) {
  await page.evaluate((top) => window.scrollTo({ top, behavior: "smooth" }), step * 620);
  await page.waitForTimeout(2300);
}
await page.waitForTimeout(1200);
await page.screenshot({ path: `${outDir}/phone-demo-end.png` });

await page.close();
if (video) {
  await video.saveAs(`${outDir}/chaosmap-phone-demo.webm`);
  console.log(`saved ${outDir}/chaosmap-phone-demo.webm`);
} else {
  throw new Error("no video recorded");
}
await context.close();
await browser.close();
