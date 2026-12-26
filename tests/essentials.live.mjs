import {createInterface} from "node:readline";
import {homedir} from "node:os";
import {join} from "node:path";
import {installation} from "./journey-edit/evidence.mjs";

const sourceOnly = process.argv[2] === "source";
let checkpoint = "installed-input";
let browser;
const unavailable = new Error("unavailable");
const input = createInterface({input: process.stdin, crlfDelay: Infinity});
const lines = input[Symbol.asyncIterator]();
async function next() {
  const {value} = await lines.next();
  if (!value || value === "unavailable") throw unavailable;
  if (Buffer.byteLength(value) > 65536) throw Error();
  return value;
}

async function reviewFrozen(ref) {
  if (sourceOnly) return;
  checkpoint = "frozen-review";
  console.log("frozen " + JSON.stringify(ref));
  if (await next() !== ["continue", ref.id, ref.edition, ref.root].join(" ")) throw Error();
}

try {
  if (process.argv.length !== (sourceOnly ? 3 : 2)) throw Error();
  const spec = installation(JSON.parse(await next()));
  checkpoint = "browser";
  const {drive} = await import("./journey-edit/edit.mjs");
  const {graphicsArgs} = await import("../essentials-ui/playwright.mjs");
  const {chromium} = await import("playwright-core");
  browser = await chromium.launch({headless: true, chromiumSandbox: true, args: graphicsArgs,
    executablePath: process.env.CHROME || join(homedir(), ".local/share/hirsel-browser/current/chrome")});
  checkpoint = "installed-session";
  const accepted = await drive(browser, spec, step => {
    checkpoint = step;
    if (step === "budget-refused" || step === "draft-retained") console.log("event " + step);
    else if (step === "source-stale-refused") console.error("edit source-stale-refused");
  }, reviewFrozen);
  await browser.close();
  browser = null;
  console.log("source-accepted " + JSON.stringify(accepted));
} catch (error) {
  if (error === unavailable) {
    console.log("unavailable");
    process.exitCode = 2;
  } else {
    console.error("edit failed at " + checkpoint);
    console.log("failed");
    process.exitCode = 1;
  }
} finally {
  input.close();
  process.stdin.pause();
  await browser?.close().catch(() => { process.exitCode = 1; });
}
