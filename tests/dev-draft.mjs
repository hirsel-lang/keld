import assert from "node:assert/strict";

// Start on an editable, saved Hirsel file. Leave the editor clean without
// submitting a save, a proposal or a landing request.
export async function checkDraftInEditor(page, entries, capture) {
  const editor = page.locator(".ed-input");
  const saved = await editor.inputValue();
  const rail = page.locator(".rail .rev");
  const refs = () => rail.evaluateAll(nodes => nodes.map(n => n.title));
  const before = await refs();
  assert.equal(before.length, 3);
  const run = async text => {
    await editor.fill(text);
    await page.locator(".mast-deck").getByRole("button", {name: "CHECK DRAFT"}).click();
    const report = page.locator(".view-compiler");
    await report.locator(".verdict, [role=alert]").first().waitFor();
    assert.match(await report.locator(".draft-scope").textContent(), /1 unsaved Hirsel file/);
    assert.deepEqual(await refs(), before);
    assert.equal(await editor.inputValue(), text);
    return report;
  };
  const broken = await run("fn damaged( {\n");
  assert.equal(await broken.locator(".verdict-bad").count(), 1, await broken.innerText());
  assert.ok(await broken.locator(".diag-jump:enabled").count());
  const repaired = await run(saved + "\n// in-memory edit\n");
  assert.equal(await repaired.locator(".verdict-ok").count(), 1, await repaired.innerText());
  assert.equal(await repaired.locator(".coverage .cov-complete").count(), entries);
  await capture();
  await editor.fill(saved);
  await page.getByRole("button", {name: "NO EDITS", exact: true}).waitFor();
  assert.equal(await page.locator(".draft-scope, .verdict").count(), 0);
  assert.deepEqual(await refs(), before);
}
