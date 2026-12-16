// Make two real edits through the workbench, then exercise the newly built UI.
import assert from "node:assert/strict";
import {mkdir, readFile} from "node:fs/promises";
import {homedir} from "node:os";
import {dirname, resolve} from "node:path";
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
  const bootSites = site.filter({hasText: "os/hub/boot.hirsel"});
  assert.equal(await bootSites.count(), 2);
  await bootSites.filter({hasText: "local/hub@1/main/main"}).click();
  await page.waitForFunction(() => document.querySelector(".ed-input")?.value.startsWith("pub fn main("));
  assert.deepEqual(await range(), [7, 11]);
  await screen("dependents");
  console.log("The editor followed the saved reference, definition and transitive callers");
}

async function coverage(count, roots) {
  await page.locator("#hd-tab-compiler").click();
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
  assert.equal(await page.locator(".deck-by").innerText(), "by agent:dev → main");
  const rail = page.locator(".rail .rev");
  assert.deepEqual(await rail.evaluateAll(elements => elements.map(el => el.title)),
    [label(receipt.head), label(receipt.tip), label(receipt.head)]);
  await page.getByRole("tab", {name: /REVIEW/}).click();
  const review = page.locator(".view-review");
  await review.getByText("fn rejects_empty_override_path()", {exact: false}).last().waitFor();
  await review.getByText("fn desktop_entry_routes_match()", {exact: false}).last().waitFor();
  assert.deepEqual(await review.locator(".diff-path").allTextContents(),
    ["dev/desktop/tests.hirsel", "os/hub/laws.hirsel"]);
  await screen("agent-proposal");
  await page.locator(".mast-deck").getByRole("button", {name: "LAND → MAIN", exact: true}).click();
  const dialog = page.locator("dialog.dlg");
  await dialog.getByText("Proposal #" + receipt.proposal + " by agent:dev.", {exact: true}).waitFor();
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
  const old = "Proposal #" + receipt.proposal + " by agent:dev.";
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

async function sessions(parent) {
  await page.locator("#hd-tab-lash").click();
  const identity = page.locator(".thread-version");
  const select = page.locator("#hd-thread-select");
  const dialog = page.locator("dialog.dlg");
  await identity.waitFor();
  assert.equal(await identity.getAttribute("title"), parent.birth);
  assert.equal(await select.inputValue(), parent.name);
  await btn("FORK").click();
  assert.ok((await dialog.innerText()).includes(parent.birth));
  await dialog.getByRole("button", {name: "FORK SESSION", exact: true}).click();
  await page.waitForFunction(old => {
    const current = document.querySelector(".thread-version");
    return current && current.title !== old;
  }, parent.birth);
  const fork = await select.inputValue();
  const birth = await identity.getAttribute("title");
  assert.ok(fork !== parent.name && fork.startsWith(parent.name.slice(0, -32)));
  assert.ok(birth && birth !== parent.birth);
  await screen("session-fork");
  await page.reload();
  await page.locator("#profile").setInputFiles(file);
  await btn("CONNECT").click();
  await page.locator(".conn-ok").waitFor();
  await page.locator(".change-row").filter({hasText: parent.change}).click();
  await page.locator("#hd-tab-lash").click();
  await select.selectOption({value: fork});
  await page.waitForFunction(id => document.querySelector(".thread-version")?.title === id, birth);
  await btn("REMOVE").click();
  assert.ok((await dialog.innerText()).includes(birth));
  await screen("confirm-removal");
  await dialog.getByRole("button", {name: "REMOVE SESSION", exact: true}).click();
  await page.waitForFunction(id => ![...document.querySelectorAll(".thread-select option")].some(o => o.value === id), fork);
  await select.selectOption({value: parent.name});
  await page.waitForFunction(id => document.querySelector(".thread-version")?.title === id, parent.birth);
  assert.deepEqual(await select.locator("option").evaluateAll(opts => opts.map(o => o.value)), [parent.name, ""]);
  console.log("The browser forked an installed session, reopened it and removed just that fork");
}

try {
  assert.ok(["navigate", "edit", "resume", "verify", "reopen", "review", "contested", "sessions"].includes(action));
  await page.goto(config.browser + "/");
  await page.locator("#profile").setInputFiles(file);
  await btn("CONNECT").click();
  await page.locator(".conn-ok").waitFor();
  const parent = action === "sessions" ? JSON.parse(await readFile(resolve(dirname(file), "session.json"), "utf8")) : null;
  const race = action === "contested" ? JSON.parse(await readFile(resolve(dirname(file), "race.json"), "utf8")) : null;
  const changeName = race?.change ?? parent?.change ?? (["review", "reopen"].includes(action) ? "agent-laws" : "improve-discovery");
  await page.locator(".change-row").filter({hasText: changeName}).click();
  if (race) {
    await contested(race);
  } else if (parent) {
    await sessions(parent);
  } else if (action === "review") {
    await reviewAgent();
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
    await coverage(4, ["dev/desktop", "os"]);
    console.log("The focused Hub and desktop project returned all four coverage rows");
  } else if (action === "verify" || action === "reopen") {
    await page.locator(".deck-title .state-landed").waitFor();
    await search.fill("LIFECYCLE   hub");
    await pathList("os/hub/lifecycle.hirsel").click();
    await page.waitForFunction(() => document.querySelector(".ed-input")?.value.includes("services: take names"));
    await search.fill("views nav.js");
    assert.equal(await page.locator('[role="treeitem"]').count(), 1);
    await pathList("dev/web/views/nav.js").click();
    await page.waitForFunction(() => document.querySelector(".ed-input")?.value.includes("terms.every(term"));
    await screen("rebuilt");
    if (action === "reopen") {
      assert.equal(await btn("NEW FILE").count(), 0);
      await select("os/hub/laws.hirsel", "fn rejects_empty_override_path()");
      assert.ok(await editor.evaluate(input => input.readOnly));
      await select("dev/desktop/tests.hirsel", "fn desktop_entry_routes_match()");
      assert.ok(await editor.evaluate(input => input.readOnly));
      await screen("authored-laws");
      console.log("The rebuilt reader opened both accepted agent edits at the new head");
    }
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
  if (config.compiler && action !== "navigate" && !parent) {
    if (action !== "verify") await navigateInventory();
    // The exported snapshot has 14 local rows and 12 non-toolchain libraries.
    await coverage(26, ["dev/agent", "dev/analysis", "dev/codebase", "dev/desktop", "os"]);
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
