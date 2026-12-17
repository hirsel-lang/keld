// Make two real edits through the workbench, then exercise the newly built UI.
import assert from "node:assert/strict";
import {mkdir, readFile} from "node:fs/promises";
import {homedir} from "node:os";
import {dirname, resolve} from "node:path";
import {chromium} from "playwright-core";
import {checkDraftInEditor} from "./dev-draft.mjs";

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
  assert.equal(await site.count(), 6);
  const bootSites = site.filter({hasText: "os/hub/boot.hirsel"});
  assert.equal(await bootSites.count(), 4);
  await bootSites.filter({hasText: "local/hub@1/main/main"}).click();
  await page.waitForFunction(() => document.querySelector(".ed-input")?.value.startsWith("pub fn main("));
  assert.deepEqual(await range(), [7, 11]);
  await screen("dependents");
  console.log("The editor followed the saved reference, definition and transitive callers");
}

async function coverage(count, roots) {
  const report = page.locator("#hd-view-compiler");
  await btn("CHECK SAVED TIP").click();
  for (const [i, root] of roots.entries()) {
    const row = report.locator('.check-progress[data-index="' + (i + 1) + '"]');
    await row.waitFor();
    assert.equal((await row.textContent()).trim(), "· " + (i + 1) + " of " + roots.length + " · " + root);
  }
  await report.locator(".verdict, [role=alert]").first().waitFor();
  await screen("compiler");
  assert.equal(await report.locator(".verdict-ok").count(), 1, await report.innerText());
  assert.equal(await report.locator(".coverage .cov-complete").count(), count, await report.innerText());
}

async function reviewAgent() {
  const receipt = JSON.parse(await readFile(resolve(dirname(file), "review.json"), "utf8"));
  const label = ref => ref.rev + " · generation " + ref.generation;
  await page.locator(".deck-title .state-proposed").waitFor();
  assert.match(receipt.author, /^agent:[0-9a-f]{40}$/);
  assert.equal(await page.locator(".deck-by").innerText(), "by " + receipt.author + " → main");
  const rail = page.locator(".rail .rev");
  assert.deepEqual(await rail.evaluateAll(elements => elements.map(el => el.title)),
    [label(receipt.head), label(receipt.tip), label(receipt.head)]);
  await page.getByRole("tab", {name: /REVIEW/}).click();
  const review = page.locator(".view-review");
  await review.getByText("fn rejects_overrides_without_a_default()", {exact: false}).last().waitFor();
  await review.getByText("fn private_profiles_are_never_static_files()", {exact: false}).last().waitFor();
  assert.deepEqual(await review.locator(".diff-path").allTextContents(),
    ["dev/desktop/place/tests.hirsel", "os/hub/laws.hirsel"]);
  // Capture diagnostics for the actual proposal before opening the owner
  // confirmation. The post-landing check below is a separate observation.
  assert.ok(config.compiler, "the installed authoring fixture needs the compiler");
  await coverage(34, ["dev/desktop", ".", "mosaic"]);
  assert.equal(await review.locator(".review-check").innerText(), "Checked 34 entries · no diagnostics.");
  assert.deepEqual(await rail.evaluateAll(elements => elements.map(el => el.title)),
    [label(receipt.head), label(receipt.tip), label(receipt.head)]);
  await screen("agent-proposal");
  await page.locator(".mast-deck").getByRole("button", {name: "LAND → MAIN", exact: true}).click();
  const dialog = page.locator("dialog.dlg");
  await dialog.getByText("Proposal #" + receipt.proposal + " by " + receipt.author + ".", {exact: true}).waitFor();
  assert.equal(await dialog.locator(".review-check").innerText(), "Checked 34 entries · no diagnostics.");
  await dialog.getByText(/no verified test run/).waitFor();
  await dialog.getByRole("button", {name: "LAND → MAIN", exact: true}).click();
  await page.locator(".deck-title .state-landed").waitFor();
  await screen("agent-landed");
  console.log("The owner reviewed the two agent edits and landed the pinned proposal");
}

async function contested(receipt) {
  const confirm = page.locator("dialog.dlg");
  await page.getByRole("tab", {name: /REVIEW/}).click();
  await page.locator(".view-review").getByText("A reviewed first draft.", {exact: false}).first().waitFor();
  await page.locator(".mast-deck").getByRole("button", {name: "LAND → MAIN", exact: true}).click();
  const old = "Proposal #" + receipt.proposal + " by " + receipt.author + ".";
  await confirm.getByText(old, {exact: true}).waitFor();
  const editorPage = await browser.newPage({viewport: {width: 1360, height: 900}});
  editorPage.setDefaultTimeout(15000);
  editorPage.on("pageerror", e => errors.push(e.name));
  await editorPage.goto(config.browser + "/");
  await editorPage.locator("#profile").setInputFiles(resolve(dirname(file), "editor.json"));
  await editorPage.getByRole("button", {name: "CONNECT", exact: true}).click();
  await editorPage.locator(".conn-ok").waitFor();
  await editorPage.locator(".change-row").filter({hasText: receipt.change}).click();
  await editorPage.locator('[role="treeitem"][data-path="review-check.txt"]').click();
  const input = editorPage.locator(".ed-input");
  await input.waitFor();
  assert.equal(await input.inputValue(), "A reviewed first draft.\n");
  assert.equal(await editorPage.getByRole("button", {name: "LAND → MAIN", exact: true}).count(), 0);
  await input.fill("A replacement needs fresh review.\n");
  await input.press("Control+s");
  await editorPage.getByRole("button", {name: "NO EDITS", exact: true}).waitFor();
  await editorPage.getByRole("button", {name: "PROPOSE", exact: true}).click();
  await editorPage.locator(".deck-title .state-proposed").waitFor();
  await page.locator(".view-review").getByText("A replacement needs fresh review.", {exact: false}).first().waitFor();
  await page.locator(".deck-title .state-proposed").waitFor();
  await confirm.getByText(old, {exact: true}).waitFor();
  await screen("superseded");
  await confirm.getByRole("button", {name: "LAND → MAIN", exact: true}).click();
  await page.getByText("Review the current proposal", {exact: false}).first().waitFor();
  assert.equal(await page.locator(".deck-title .state-landed").count(), 0);
  await page.locator(".mast-deck").getByRole("button", {name: "LAND → MAIN", exact: true}).click();
  assert.ok(!(await confirm.innerText()).includes(old));
  await confirm.getByRole("button", {name: "CANCEL", exact: true}).click();
  await editorPage.close();
  await screen("review-needed");
  console.log("The earlier owner confirmation could not land the replacement proposal");
}

try {
  assert.ok(["draft", "navigate", "edit", "resume", "verify", "reopen", "review", "contested"].includes(action));
  await page.goto(config.browser + "/");
  await page.locator("#profile").setInputFiles(file);
  await btn("CONNECT").click();
  await page.locator(".conn-ok").waitFor();
  const race = action === "contested" ? JSON.parse(await readFile(resolve(dirname(file), "race.json"), "utf8")) : null;
  const changeName = race?.change ?? (["review", "reopen"].includes(action) ? "agent-laws" : "improve-discovery");
  await page.locator(".change-row").filter({hasText: changeName}).click();
  if (race) {
    await contested(race);
  } else if (action === "review") {
    await reviewAgent();
  } else if (action === "draft") {
    assert.ok(config.compiler);
    await select("dev/desktop/place/main.hirsel", "fn site_asset(");
    await checkDraftInEditor(page, 3, () => screen("draft"));
  } else if (action === "navigate") {
    assert.ok(config.compiler);
    await navigateInventory();
    await btn("AUTHORITY").click();
    await page.locator(".symbol-result").getByText("AUTHORITY", {exact: true}).waitFor();
    assert.match(await page.locator(".symbol-result").innerText(), /No authority information/);
    await btn("CHECK SAVED TIP").click();
    await page.locator(".check-progress").waitFor();
    await btn("STOP CHECK").click();
    await page.getByText("Check stopped.", {exact: false}).first().waitFor();
    assert.equal(await page.locator(".verdict").count(), 0);
    await coverage(32, ["dev/desktop", "."]);
    console.log("The focused Hub and desktop project returned all 32 coverage rows");
  } else if (action === "verify" || action === "reopen") {
    await page.locator(".deck-title .state-landed").waitFor();
    await search.fill("LIFECYCLE   os\\hub");
    await pathList("os/hub/lifecycle.hirsel").click();
    await page.waitForFunction(() => document.querySelector(".ed-input")?.value.includes("places.list(apps, after, PAGE_LIMIT)"));
    await search.fill("web\\views nav.js");
    assert.equal(await page.locator('[role="treeitem"]').count(), 1);
    await pathList("dev/web/views/nav.js").click();
    await page.waitForFunction(() => document.querySelector(".ed-input")?.value.includes('ui.filter.trim().replaceAll("\\\\", "/")'));
    await screen("rebuilt");
    if (action === "reopen") {
      assert.equal(await btn("NEW FILE").count(), 0);
      await select("os/hub/laws.hirsel", "fn rejects_overrides_without_a_default()");
      assert.ok(await editor.evaluate(input => input.readOnly));
      await select("dev/desktop/place/tests.hirsel", "fn private_profiles_are_never_static_files()");
      assert.ok(await editor.evaluate(input => input.readOnly));
      await screen("authored-laws");
      console.log("The rebuilt reader opened both accepted agent edits at the new head");
    }
    console.log("Rebuilt Dev searched its own new source using mixed path separators");
  } else if (action !== "resume" || !(await page.locator(".deck-title .state-landed").count())) {
    const proposed = action === "resume" && await page.locator(".deck-title .state-proposed").count();
    if (!proposed) {
      await change("os/hub/lifecycle.hirsel", "fn inventory(", text => text
        .replace("type Page: codec + send {", "const PAGE_LIMIT: u32 = 64u32\n\ntype Page: codec + send {")
        .replace("page.limit > 64u32", "page.limit > PAGE_LIMIT")
        .replace("places.list(apps, after, 64u32)", "places.list(apps, after, PAGE_LIMIT)"));
      await change("dev/web/views/nav.js", "function fileTree(", text => text
        .replace("ui.filter.trim().toLowerCase()", 'ui.filter.trim().replaceAll("\\\\", "/").toLowerCase()'));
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
  if (config.compiler && action !== "navigate" && action !== "draft") {
    if (action !== "verify") await navigateInventory();
    // Count each checked member and pin in its own workspace, including shared libraries.
    await coverage(34, ["dev/desktop", ".", "mosaic"]);
    console.log("The installed Compiler returned complete coverage for all three source roots");
  }
  assert.deepEqual(errors, []);
} catch (error) {
  await screen("failure").catch(() => {});
  console.error("Browser failed", error.name, error.message.split("\n")[0], errors);
  process.exitCode = 1;
} finally {
  await browser.close();
}
