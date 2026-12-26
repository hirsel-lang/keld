import assert from "node:assert/strict";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";

export const desktop = {viewport: {width: 1280, height: 860}};
export const portrait = {width: 390, height: 844};
export const mobile = {viewport: portrait, isMobile: true, hasTouch: true, deviceScaleFactor: 2};

export function launch() {
  return chromium.launch({
    chromiumSandbox: true, headless: true,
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
  await locator.scrollIntoViewIfNeeded();
  const [x, y] = await centre(locator);
  const {width, height} = page.viewportSize();
  assert.ok(x >= 0 && x < width && y >= 0 && y < height);
  if (name === "jo") await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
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
