import assert from "node:assert/strict";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {frame, graphicsArgs} from "../../essentials-ui/playwright.mjs";
import {chromium} from "playwright-core";

export const desktop = {viewport: {width: 1280, height: 860}};
export const portrait = {width: 390, height: 844};
export const mobile = {viewport: portrait, isMobile: true, hasTouch: true, deviceScaleFactor: 2};

export function launch() {
  return chromium.launch({
    chromiumSandbox: true, headless: true, args: graphicsArgs,
    executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
  });
}

export async function viewport(jo, size) {
  const {page} = jo;
  await page.setViewportSize(size);
  await page.waitForFunction(({width, height}) =>
    innerWidth === width && innerHeight === height && devicePixelRatio === 2 &&
    navigator.maxTouchPoints > 0 && matchMedia("(orientation: portrait)").matches === (height > width) &&
    document.documentElement.scrollWidth <= width, size);
  await frame(page);
  jo.record("viewport", {...size, dpr: 2});
}

export async function centre(locator) {
  await locator.waitFor({state: "visible"});
  const box = await locator.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0);
  return [box.x + box.width / 2, box.y + box.height / 2];
}

export async function press(client, locator) {
  const {page, name} = client;
  await locator.evaluate(el => el.scrollIntoView({block: "nearest", inline: "nearest"}));
  await frame(page);
  const [x, y] = await centre(locator);
  const {width, height} = page.viewportSize();
  assert.ok(x >= 0 && x < width && y >= 0 && y < height);
  if (name === "jo") await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

export async function drag({page, name}, points) {
  const {width, height} = page.viewportSize();
  assert.ok(points.length >= 2 && points.every(([x, y]) => x >= 0 && x < width && y >= 0 && y < height));
  const [first, ...rest] = points;
  if (name !== "jo") {
    await page.mouse.move(...first);
    await page.mouse.down();
    try {
      for (const point of rest) await page.mouse.move(...point);
    } finally {
      await page.mouse.up();
    }
    return;
  }
  const session = await page.context().newCDPSession(page);
  const touch = (type, point) => session.send("Input.dispatchTouchEvent", {
    type, touchPoints: point ? [{x: point[0], y: point[1], id: 1}] : [],
  });
  try {
    await touch("touchStart", first);
    for (const point of rest) await touch("touchMove", point);
    await touch("touchEnd");
  } catch (error) {
    await touch("touchCancel").catch(() => {});
    throw error;
  } finally {
    await session.detach();
  }
}

export async function reconnect(jo, during) {
  const {page, context} = jo;
  const destination = page.url();
  await context.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  // Leaving the document also closes an already established socket.
  await page.goto("about:blank");
  jo.record("disconnected");
  await during();
  await context.setOffline(false);
  await visit(jo, destination);
  await page.waitForFunction(() => navigator.onLine);
  jo.record("reconnected");
}

export async function visit(client, url) {
  const response = await client.page.goto(url, {waitUntil: "domcontentloaded"});
  assert.ok(response?.ok());
}
