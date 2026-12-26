import {execFileSync} from "node:child_process";
import {cp, mkdir, mkdtemp, rename, rm} from "node:fs/promises";
import {homedir} from "node:os";
import {join, resolve} from "node:path";

const source = import.meta.dirname;
const out = resolve(source, "../out");
const hirsel = process.env.HIRSEL || "hirsel";
const scratch = join(homedir(), ".cache/hirsel-scratch");
await mkdir(scratch, {recursive: true});
await mkdir(out, {recursive: true});
const build = await mkdtemp(join(scratch, "keld-home-"));
const stage = await mkdtemp(join(out, ".home-"));
const run = (...args) => execFileSync(hirsel, args, {cwd: build, stdio: "inherit"});
try {
  await cp(join(source, "ui"), join(build, "ui"), {recursive: true});
  run("sdk", "ts", "ui", "--target", "wasm32-unknown-unknown", "--locked", "-o", "sdk");
  run("assets", "export", "ui", "--from", "ui_host_web", "--output", "assets");
  for (const file of ["index.html", "mark.svg", "home.css", "home.js", "catalog.js", "inventory.js", "fonts", "canvas"]) {
    await cp(join(source, file), join(stage, file), {recursive: true});
  }
  for (const file of ["index.js", "codec.js", "compute.wasm"]) {
    await cp(join(build, "sdk", file), join(stage, "sdk", file));
  }
  await cp(join(build, "assets/ui_host_web/web"), join(stage, "web"), {recursive: true});
  await rm(join(out, "home"), {force: true, recursive: true});
  await rename(stage, join(out, "home"));
} finally {
  await rm(build, {force: true, recursive: true});
  await rm(stage, {force: true, recursive: true});
}
