import assert from "node:assert/strict";
import {visit} from "./devices.mjs";

export function address(raw) {
  assert.equal(typeof raw, "string");
  const url = new URL(raw);
  assert.ok(["http:", "https:"].includes(url.protocol) && !url.username && !url.password);
  return url.href;
}

export async function scan(ada, display) {
  const {default: decode} = await import("jsqr");
  const {PNG} = await import("pngjs");
  const page = await ada.context.newPage();
  try {
    await visit({page}, display);
    const qr = page.getByRole("img", {name: "Invitation QR", exact: true});
    await qr.waitFor();
    const clip = await qr.boundingBox();
    assert.ok(clip && clip.width > 0 && clip.height > 0);
    const {data, width, height} = PNG.sync.read(await page.screenshot({clip}));
    const decoded = decode(new Uint8ClampedArray(data), width, height);
    assert.ok(decoded);
    const invitation = address(decoded.data);
    ada.record("qr-decoded");
    return invitation;
  } finally {
    await page.close();
  }
}
