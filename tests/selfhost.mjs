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
  assert.notEqual(prior, updated);
  await editor.fill(updated);
  await btn("SAVE 1").waitFor();
  await editor.press("Control+s");
  await btn("NO EDITS").waitFor();
  assert.equal(await editor.inputValue(), updated);
  console.log("Saved through Dev", path);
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
  } else {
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
    await page.locator("#hd-tab-compiler").click();
    await btn("CHECK SAVED TIP").click();
    const report = page.locator("#hd-view-compiler");
    await report.locator(".verdict, [role=alert]").first().waitFor();
    await screen("compiler");
    assert.equal(await report.locator(".verdict-ok").count(), 1, await report.innerText());
    // Four workspace declarations, nine member packages and one standalone desktop.
    assert.equal(await report.locator(".coverage .cov-complete").count(), 14, await report.innerText());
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
