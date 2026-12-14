import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const label = process.argv[2] ?? "before";
const outDir = "demo/design";
const base = process.env.DEMO_URL ?? "http://localhost:4400";

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();

async function shot(width, height, name, act) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".origin", { timeout: 15_000 });
  await page.waitForTimeout(900);
  if (act) await act(page);
  await page.screenshot({ path: `${outDir}/${label}-${name}.png` });
  await context.close();
}

await shot(1440, 900, "desktop");
await shot(390, 844, "mobile");

await browser.close();
console.log(`saved ${label} screenshots to ${outDir}`);
