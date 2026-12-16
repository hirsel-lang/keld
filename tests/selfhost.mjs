// Make two real edits through the workbench, then exercise the newly built UI.
import assert from "node:assert/strict";
import {mkdir, readFile} from "node:fs/promises";
import {homedir} from "node:os";
import {resolve} from "node:path";
import {chromium} from "playwright-core";

const [file, output, action] = process.argv.slice(2);
const config = JSON.parse(await readFile(file, "utf8"));
await mkdir(output, {recursive: true});
const browser = await chromium.launch({
  headless: true, chromiumSandbox: true,
  executablePath: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
});
const page = await browser.newPage({viewport: {width: 1440, height: 900}});
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", e => errors.push(e.name));
page.on("response", r => { if (!r.ok()) errors.push([new URL(r.url()).pathname, r.status()]); });

const screen = label => page.screenshot({path: resolve(output, label + ".png")});
const btn = name => page.getByRole("button", {name, exact: true});
const pathList = path => page.locator('[role="treeitem"][data-path="' + path + '"]');
const search = page.locator("#hd-file-filter");
const editor = page.locator(".ed-input");

async function select(path, expected) {
  await page.getByRole("tab", {name: /SOURCE/}).click();
  await search.fill(path);
  await pathList(path).click();
  await page.waitForFunction(t => document.querySelector(".ed-input")?.value.includes(t), expected);
  return editor.inputValue();
}

async function change(path, expected, transform) {
  const prior = await select(path, expected);
  const updated = transform(prior);
  if (action === "resume" && prior === updated) return;
  assert.notEqual(prior, updated);
  await editor.fill(updated);
  await btn("SAVE 1").waitFor();
  await editor.press("Control+s");
  await btn("NO EDITS").waitFor();
  assert.equal(await editor.inputValue(), updated);
  console.log("Saved through Dev", path);
}

async function navigateInventory() {
  const path = "os/hub/lifecycle.hirsel";
  const code = await select(path, "fn inventory(");
  const reference = code.lastIndexOf("inventory(m,");
  const definition = code.indexOf("fn inventory(") + 3;
  assert.ok(reference > definition && definition > 2);
  await page.locator("#hd-tab-compiler").click();
  await page.getByLabel("Symbol name", {exact: true}).fill("inventory");
  await btn("REFERENCES").click();
  const result = page.locator(".symbol-result");
  const site = result.locator(".symbol-site");
  await site.first().waitFor();
  assert.equal(await site.count(), 1);
  assert.match(await result.innerText(), /local\/hub@1\/main\/inventory/);
  assert.doesNotMatch(await result.innerText(), /Incomplete/);
  await site.click();
  const range = () => editor.evaluate(el => [el.selectionStart, el.selectionEnd]);
  assert.deepEqual(await range(), [reference, reference + 9]);
  await btn("DEFINITION HERE").click();
  await result.getByText("DEFINITION", {exact: true}).waitFor();
  assert.equal(await site.count(), 1);
  await site.click();
  assert.deepEqual(await range(), [definition, definition + 9]);
  await screen("definition");
  await btn("DEPENDENTS").click();
  await result.getByText("DEPENDENTS", {exact: true}).waitFor();
  assert.equal(await site.count(), 4);
  await site.filter({hasText: "os/hub/boot.hirsel"}).click();
  await page.waitForFunction(() => document.querySelector(".ed-input")?.value.startsWith("pub fn main("));
  assert.deepEqual(await range(), [7, 11]);
  await screen("dependents");
  console.log("The installed editor followed the saved reference, definition and transitive callers");
}

try {
  await page.goto(config.browser + "/");
  await page.locator("#profile").setInputFiles(file);
  await btn("CONNECT").click();
  await page.locator(".conn-ok").waitFor();
  await page.locator(".change-row").filter({hasText: "improve-discovery"}).click();
  if (action === "verify") {
    await page.locator(".deck-title .state-landed").waitFor();
    await search.fill("LIFECYCLE   hub");
    await pathList("os/hub/lifecycle.hirsel").click();
    await page.waitForFunction(() => document.querySelector(".ed-input")?.value.includes("services: take names"));
    await search.fill("views nav.js");
    assert.equal(await page.locator('[role="treeitem"]').count(), 1);
    await pathList("dev/web/views/nav.js").click();
    await page.waitForFunction(() => document.querySelector(".ed-input")?.value.includes("terms.every(term"));
    await screen("rebuilt");
    console.log("Rebuilt Dev searched its own new source using multiple path terms");
  } else if (action !== "resume" || !(await page.locator(".deck-title .state-landed").count())) {
    const proposed = action === "resume" && await page.locator(".deck-title .state-proposed").count();
    if (!proposed) {
      await change("os/hub/lifecycle.hirsel", "fn inventory(", text => text
        .replace("children: List[places.Child]\n", "children: List[places.Child],\n    services: List[String]\n")
        .replace("inventory(apps: places.Places, revision:", "inventory(m: Manager, revision:")
        .replace("let children = places.list(apps, page.after, page.limit)", [
          "let mut names: List[String] = list.new()",
          "    for item in m.services {",
          "        list.push(mut names, clone(item.name))",
          "    }",
          "    let children = places.list(m.apps, page.after, page.limit)",
        ].join("\n"))
        .replace("), children: take children))", "), children: take children, services: take names))")
        .replace("inventory(m.apps, revision, p)", "inventory(m, revision, p)"));
      await change("dev/web/views/nav.js", "function fileTree(", text => text
        .replace("rows = paths.filter((p) => p.toLowerCase().includes(q)).sort()",
                 "const terms = q.split(/\\s+/);\n    rows = paths.filter((p) => terms.every(term => p.toLowerCase().includes(term))).sort()"));
      await btn("PROPOSE").click();
      await page.locator(".deck-title .state-proposed").waitFor();
    }
    await page.getByRole("tab", {name: /REVIEW/}).click();
    await page.getByText("os/hub/lifecycle.hirsel", {exact: true}).first().waitFor();
    await screen("proposal");
    await page.locator(".mast-deck").getByRole("button", {name: "LAND → MAIN", exact: true}).click();
    await page.locator("dialog.dlg").getByRole("button", {name: "LAND → MAIN", exact: true}).click();
    await page.locator(".deck-title .state-landed").waitFor();
    await screen("landed");
    console.log("Reviewed and landed both source edits through Dev");
  }
  if (config.compiler) {
    if (action !== "verify") await navigateInventory();
    await page.locator("#hd-tab-compiler").click();
    await btn("CHECK SAVED TIP").click();
    const report = page.locator("#hd-view-compiler");
    await report.locator(".verdict, [role=alert]").first().waitFor();
    await screen("compiler");
    assert.equal(await report.locator(".verdict-ok").count(), 1, await report.innerText());
    // The exported snapshot has 14 local rows and 12 non-toolchain libraries.
    assert.equal(await report.locator(".coverage .cov-complete").count(), 26, await report.innerText());
    console.log("The installed Compiler returned complete coverage for all five source roots");
  }
  assert.deepEqual(errors, []);
} catch (error) {
  await screen("failure").catch(() => {});
  console.error("Browser failed", error.name, error.message.split("\n")[0], errors);
  process.exitCode = 1;
} finally {
  await browser.close();
}
