import assert from "node:assert/strict";
import {mkdir, mkdtemp, writeFile} from "node:fs/promises";
import {homedir} from "node:os";
import {join} from "node:path";
import {desktop, launch, mobile} from "./devices.mjs";

export async function session(check, run) {
  const scratch = join(homedir(), ".cache/hirsel-scratch");
  await mkdir(scratch, {recursive: true});
  const dir = await mkdtemp(join(scratch, "keld-browser-"));
  const start = performance.now();
  let browser, step = "launch", status = "failed", failure;
  const clients = {};
  try {
    browser = await launch();
    for (const name of ["ada", "ben", "jo"]) {
      const context = await browser.newContext(name === "jo" ? mobile : desktop);
      context.setDefaultTimeout(12000);
      const page = await context.newPage();
      const events = [];
      const record = (event, data = {}) => events.push({event, ms: Math.round(performance.now() - start), ...data});
      page.on("pageerror", () => record("page-error"));
      clients[name] = {name, page, context, events, record};
    }
    await run(clients, action => { step = action; });
    step = "page-errors";
    for (const {events} of Object.values(clients)) assert.ok(!events.some(e => e.event === "page-error"));
    status = "passed";
  } catch (error) {
    failure = error.name === "TimeoutError" ? "timeout" : error.code === "ERR_ASSERTION" ? "mismatch" : "error";
    process.exitCode = 1;
  } finally {
    await browser?.close();
    const result = {check, status, step, failure, chromium: browser?.version()};
    for (const {name, events} of Object.values(clients)) {
      await writeFile(join(dir, name + ".json"), JSON.stringify({...result, name, events}, null, 2) + "\n");
    }
    console.error(JSON.stringify({...result, dir}));
  }
}
