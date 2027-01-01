// Writes the complete static site to out/pages. Run it from the Keld root, or
// pass the package store: node web/build.mjs [STORE]
import {execFile} from "node:child_process";
import {cp, mkdir, mkdtemp, rename, rm} from "node:fs/promises";
import {join, relative} from "node:path";
import {promisify} from "node:util";

const root = join(import.meta.dirname, "..");
const [store = join(root, ".hirsel/package-store")] = process.argv.slice(2);
const target = join(root, "out/pages");
await mkdir(join(root, "out"), {recursive: true});
const ui = join(root, "web/ui");
const stage = await mkdtemp(join(ui, ".build-"));

async function hirsel(cwd, ...args) {
  const run = promisify(execFile)(process.env.HIRSEL || "hirsel", args, {cwd, maxBuffer: 1 << 26});
  await run.catch(error => { throw new Error(["hirsel", ...args].join(" ") + "\n" + error.stderr); });
}

async function view(name) {
  const built = join(stage, "sdk-" + name);
  await hirsel(ui, "sdk", "ts", name, "--locked", "--target", "wasm32-unknown-unknown", "--output", relative(ui, built));
  await mkdir(join(stage, "pages/ui", name), {recursive: true});
  for (const file of ["index.js", "codec.js", "artifact.js", "compute.wasm"]) {
    await rename(join(built, file), join(stage, "pages/ui", name, file));
  }
}

async function host() {
  const built = join(stage, "host");
  await hirsel(ui, "assets", "export", "page", "--from", "ui_host_web", "--output", relative(ui, built));
  await rename(join(built, "ui_host_web"), join(stage, "pages/ui/host"));
}

// Pages learn every other app's shape from the Hub, so only the Hub's own
// description and the shared client are built here.
async function client() {
  const built = join(stage, "sdk");
  await hirsel(root, "sdk", "ts", "os/hub", "--frozen", "--browser-only", "--package-store", store,
    "--describe-out", relative(root, join(stage, "hub.bin")), "--output", relative(root, join(built, "hub")));
  await mkdir(join(stage, "pages/sdk"));
  await rename(join(built, "client"), join(stage, "pages/sdk/client"));
  await rename(join(stage, "hub.bin"), join(stage, "pages/sdk/hub.bin"));
}

try {
  await cp(join(root, "web/pages"), join(stage, "pages"), {recursive: true});
  await cp(join(root, "web/fonts"), join(stage, "pages/fonts"), {recursive: true});
  await mkdir(join(stage, "pages/ui"));
  // `assets export` does not fetch, so the UI packages must be in the store before the parallel steps.
  await hirsel(ui, "fetch", ".", "--locked");
  const built = await Promise.allSettled([view("page"), view("mosaic"), host(), client()]);
  for (const {status, reason} of built) if (status === "rejected") throw reason;
  await rm(target, {recursive: true, force: true});
  await rename(join(stage, "pages"), target);
} finally {
  await rm(stage, {recursive: true, force: true});
}
