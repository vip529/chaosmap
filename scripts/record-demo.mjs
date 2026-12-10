import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const baseUrl = process.env.DEMO_URL ?? "http://localhost:4400";
const outDir = "demo";

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: outDir, size: { width: 1440, height: 900 } },
});
const page = await context.newPage();
const video = page.video();

await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
await page.waitForSelector(".live-pill", { timeout: 20_000 });
await page.waitForTimeout(1600);

await page.getByRole("button", { name: "Run cascade" }).click();
await page.waitForTimeout(8000);
await page.screenshot({ path: `${outDir}/shot-cascade.png` });

try {
  await page.locator('.react-flow__node[data-id="queue:qstash"]').click({ force: true, timeout: 5000 });
} catch {
  await page.locator(".react-flow__node").first().click({ force: true });
}
await page.waitForTimeout(2400);
await page.screenshot({ path: `${outDir}/shot-evidence.png` });

await page.getByRole("button", { name: "RAG vs 4M" }).click();
await page.waitForTimeout(2800);
await page.screenshot({ path: `${outDir}/shot-rag.png` });

await page.getByRole("button", { name: "Board" }).click();
await page.waitForTimeout(1600);

await page.close();

if (video) {
  await video.saveAs(`${outDir}/chaosmap-demo.webm`);
  console.log(`saved ${outDir}/chaosmap-demo.webm`);
} else {
  throw new Error("no video recorded");
}

await context.close();
await browser.close();
