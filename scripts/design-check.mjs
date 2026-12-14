import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const outDir = "demo/design";
const base = process.env.DEMO_URL ?? "http://localhost:4400";

await mkdir(outDir, { recursive: true });

function channel(value) {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  );
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

assert.ok(contrast("#55564f", "#faf9f6") >= 4.5, "muted text contrast");
assert.ok(contrast("#686960", "#faf9f6") >= 4.5, "muted-2 text contrast");
assert.ok(contrast("#bd3152", "#faf9f6") >= 4.5, "coral contrast");
assert.ok(contrast("#ab5512", "#faf9f6") >= 4.5, "amber contrast");
assert.ok(contrast("#ab380a", "#faf9f6") >= 4.5, "burnt orange contrast");

async function checkAction(button, state) {
  const colors = await button.evaluate((el) => {
    const css = getComputedStyle(el);
    const hex = (rgb) => "#" + rgb.match(/\d+/g).slice(0, 3)
      .map((v) => Number(v).toString(16).padStart(2, "0")).join("");
    return [hex(css.color), hex(css.backgroundColor)];
  });
  const ratio = contrast(...colors);
  console.log(state, colors, ratio.toFixed(2));
  assert.ok(ratio >= 4.5, state + " button contrast");
}

const browser = await chromium.launch();

async function noOverflow(page, label) {
  const delta = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(delta <= 0, `${label}: horizontal overflow of ${delta}px`);
}

async function within(page, selector, width, height, label) {
  const box = await page.locator(selector).first().boundingBox();
  assert.ok(box, `${label}: no bounding box`);
  assert.ok(
    box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1,
    `${label}: clipped ${JSON.stringify(box)} in ${width}x${height}`,
  );
  return box;
}

async function zoomOf(page) {
  const transform = await page.evaluate(
    () => document.querySelector(".react-flow__viewport")?.getAttribute("style") ?? "",
  );
  const match = /scale\(([\d.]+)\)/.exec(transform);
  return match ? Number(match[1]) : null;
}

async function openDesktop() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".replay", { timeout: 15_000 });
  await page.waitForTimeout(700);
  return { context, page };
}

async function openPhone() {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".replay", { timeout: 15_000 });
  await page.waitForTimeout(700);
  return { context, page };
}

{
  const { context, page } = await openDesktop();

  assert.equal(await page.locator("h1").innerText(), "Duplicate webhook");
  assert.equal(await page.getByRole("button", { name: "Trace impact" }).isVisible(), true);
  assert.equal(await page.locator(".step-node").count(), 7);
  await noOverflow(page, "desktop open");
  const zoom = await zoomOf(page);
  assert.ok(zoom !== null && zoom >= 0.7, `desktop path zoom too small: ${zoom}`);
  await page.screenshot({ path: `${outDir}/after-desktop-open.png` });

  const action = page.getByRole("button", { name: "Trace impact" });
  await checkAction(action, "default");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.ok(await action.evaluate((el) => el.matches(":focus-visible")));
  await checkAction(action, "keyboard");
  await action.screenshot({ path: `${outDir}/button.png` });
  await page.screenshot({ path: `${outDir}/focus.png` });
  await action.hover();
  await page.waitForTimeout(250);
  await checkAction(action, "hover");
  const focus = await page.evaluate(() => {
    const el = document.activeElement;
    const style = el ? getComputedStyle(el) : null;
    return {
      text: el?.textContent?.trim().slice(0, 24) ?? "",
      width: style?.outlineWidth ?? "0px",
      style: style?.outlineStyle ?? "none",
    };
  });
  assert.ok(
    focus.width !== "0px" && focus.style !== "none",
    `no visible keyboard focus: ${JSON.stringify(focus)}`,
  );

  await page.getByRole("button", { name: "Trace impact" }).click();
  await page.waitForTimeout(1900);
  assert.match(await page.locator(".step-meter").innerText(), /Step 2 of 7/);
  await page.screenshot({ path: `${outDir}/after-desktop-tracing.png` });

  await page.getByRole("button", { name: "Pause" }).click();
  const paused = await page.locator(".step-meter").innerText();
  await page.getByRole("button", { name: "Next step" }).click();
  await page.waitForTimeout(250);
  assert.notEqual(await page.locator(".step-meter").innerText(), paused);

  await page.locator(".react-flow__node").nth(0).click();
  await page.waitForSelector(".evidence", { timeout: 5000 });
  assert.match(await page.locator(".evidence__ref").innerText(), /qstash\.ts/);
  assert.match(await page.locator(".source-lines").innerText(), /deduplicationId/);
  await within(page, ".evidence", 1440, 900, "desktop evidence panel");
  await page.screenshot({ path: `${outDir}/after-desktop-evidence.png` });

  const board = await page.locator(".stage").boundingBox();
  const cards = await page
    .locator(".step-node")
    .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().right));
  assert.ok(
    board && cards.every((right) => right <= board.x + board.width),
    "source panel clips the path",
  );
  const before = await page.evaluate(
    () => document.querySelector(".react-flow__viewport")?.getAttribute("style") ?? "",
  );
  await page.locator(".react-flow__node").nth(4).click();
  await page.waitForTimeout(800);
  const after = await page.evaluate(
    () => document.querySelector(".react-flow__viewport")?.getAttribute("style") ?? "",
  );
  assert.notEqual(before, after, "camera did not follow the selected step");

  await page.getByRole("button", { name: "Close source panel" }).click();
  await page.getByRole("button", { name: "Compare results" }).click();
  await page.waitForSelector(".compare", { timeout: 5000 });
  const compare = await page.locator(".compare").innerText();
  assert.match(compare, /81%/);
  assert.match(compare, /1 of 3/);
  assert.equal(await page.getByText("2 scenarios not measured yet").isVisible(), true);
  await within(page, ".compare", 1440, 900, "desktop comparison");
  await page.screenshot({ path: `${outDir}/after-desktop-compare.png` });
  await page.getByRole("button", { name: "Close comparison" }).click();

  await page.getByRole("button", { name: "Show full architecture" }).click();
  await page.waitForSelector(".react-flow__node", { timeout: 5000 });
  await page.waitForTimeout(700);
  assert.ok((await page.locator(".react-flow__node").count()) > 100);
  await noOverflow(page, "desktop architecture");
  await page.screenshot({ path: `${outDir}/after-desktop-architecture.png` });
  await page.getByRole("button", { name: "Back to impact path" }).click();

  await page.getByRole("button", { name: "Reset" }).click();
  assert.equal(await page.locator(".step-meter").innerText(), "Ready");

  await context.close();
}

{
  const { context, page } = await openPhone();

  assert.equal(await page.locator(".stage .react-flow").count(), 0);
  assert.equal(await page.locator(".sequence__row").count(), 7);

  const consequences = await page.locator(".sequence__consequence").allInnerTexts();
  assert.equal(new Set(consequences).size, 7, "step consequences must be distinct");
  assert.equal(
    consequences.filter((text) => text === "Data can be wrong").length,
    0,
    "the step sequence must not repeat severity words",
  );
  assert.equal(
    await page.locator(".provenance").getByText("Predicted path", { exact: true }).count(),
    1,
    "the predicted-path note must appear exactly once",
  );
  await noOverflow(page, "phone open");

  const buttons = await page.locator("button:visible").evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        name: element.textContent?.trim().slice(0, 24) ?? "",
        width: rect.width,
        height: rect.height,
      };
    }),
  );
  for (const button of buttons) {
    assert.ok(button.height >= 44, `touch target too short: ${JSON.stringify(button)}`);
  }

  const small = await page.evaluate(() =>
    [".provenance", ".sequence__consequence"].map((selector) => {
      const element = document.querySelector(selector);
      return { selector, size: element ? getComputedStyle(element).fontSize : null };
    }),
  );
  for (const entry of small) {
    const size = entry.size ? Number.parseFloat(entry.size) : 0;
    assert.ok(size >= 11, `text too small: ${JSON.stringify(entry)}`);
  }

  await page.screenshot({ path: `${outDir}/after-mobile-open.png` });

  await page.getByRole("button", { name: "Trace impact" }).click();
  await page.waitForTimeout(1900);
  assert.match(await page.locator(".step-meter").innerText(), /Step 2 of 7/);
  await page.screenshot({ path: `${outDir}/after-mobile-tracing.png` });

  await page.locator(".sequence__row").nth(0).click();
  await page.waitForSelector(".evidence", { timeout: 5000 });
  const firstEvidence = await page.locator(".evidence").innerText();
  assert.match(firstEvidence, /Upstash QStash/);
  assert.match(firstEvidence, /Data can be wrong/);
  assert.match(await page.locator(".evidence__state").innerText(), /predicted/i);
  await within(page, ".evidence", 390, 844, "phone evidence sheet");
  assert.match(await page.locator(".source-lines").innerText(), /deduplicationId/);
  await page.screenshot({ path: `${outDir}/after-mobile-evidence.png` });
  await page.getByRole("button", { name: "Close source panel" }).click();

  await page.locator(".sequence__row").nth(3).click();
  await page.waitForSelector(".evidence", { timeout: 5000 });
  assert.match(await page.locator(".evidence").innerText(), /Tinybird analytics/);
  await page.getByRole("button", { name: "Close source panel" }).click();

  await page.getByRole("button", { name: "Compare results" }).click();
  await page.waitForSelector(".compare", { timeout: 5000 });
  await within(page, ".compare", 390, 844, "phone comparison");
  await page.screenshot({ path: `${outDir}/after-mobile-compare.png` });
  await page.getByRole("button", { name: "Close comparison" }).click();

  await page.getByRole("button", { name: "Reset" }).click();
  assert.equal(await page.locator(".step-meter").innerText(), "Ready");

  await context.close();
}

{
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".replay", { timeout: 15_000 });
  await page.getByRole("button", { name: "Trace impact" }).click();
  await page.waitForTimeout(600);
  const duration = await page.evaluate(() => {
    const edge = document.querySelector(".react-flow__edge path");
    return edge ? getComputedStyle(edge).animationDuration : "none";
  });
  assert.ok(
    duration === "none" || Number.parseFloat(duration) <= 0.01,
    `reduced motion not respected: ${duration}`,
  );
  await context.close();
}

await browser.close();
console.log(`design checks passed, screenshots in ${outDir}`);
