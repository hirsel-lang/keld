import assert from "node:assert/strict";

export const role = (p, type, name) => p.getByRole(type, {name, exact:typeof name === "string"});
export const control = (p, name) => role(p, "button", name);
export const textbox = (p, name) => role(p, "textbox", name);
export const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

export async function activate(p, name, type = "button") {
  await press(p, role(p, type, name), name);
}

export async function press(p, item, name = "control") {
  await item.waitFor();
  await frame(p);
  assert.notEqual(await item.getAttribute("aria-disabled"), "true", name);
  const {width, height} = p.viewportSize();
  let rect = await item.boundingBox();
  for (let attempt = 0; attempt < 30; attempt++) {
    assert.ok(rect && rect.width > 0 && rect.height > 0, name);
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    assert.ok(x > 0 && x < width, name + " is outside the viewport");
    if (y > 0 && y < height) {
      if (await p.evaluate(() => navigator.maxTouchPoints > 0)) await p.touchscreen.tap(x, y);
      else await p.mouse.click(x, y);
      await frame(p);
      return;
    }
    await p.mouse.move(x, height / 2);
    await p.mouse.wheel(0, y - height / 2);
    await frame(p);
    rect = await item.boundingBox();
  }
  assert.fail("Could not bring " + name + " into view");
}

export async function fill(p, name, value) {
  await activate(p, name, "textbox");
  await p.keyboard.press("Control+a");
  await p.keyboard.insertText(value);
  await frame(p);
  assert.equal(await textbox(p, name).textContent(), value);
}

export const graphicsArgs = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-extensions"];
