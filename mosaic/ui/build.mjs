import {execFileSync} from "node:child_process";
import {copyFile, cp, mkdir, mkdtemp, rename, rm} from "node:fs/promises";
import {join, relative} from "node:path";

const cwd = import.meta.dirname;
const target = join(cwd, "../web/ui");
const stage = await mkdtemp(join(cwd, ".build-"));
const run = (...args) => execFileSync(process.env.HIRSEL || "hirsel", args, {cwd, stdio: "inherit"});
try {
  run("sdk", "ts", "web", "--locked", "--target", "wasm32-unknown-unknown", "-o", relative(cwd, join(stage, "sdk")));
  run("assets", "export", "web", "--from", "ui_host_web", "--output", relative(cwd, join(stage, "host")));
  const output = join(stage, "public");
  await mkdir(join(output, "sdk"), {recursive: true});
  for (const file of ["compute.wasm", "index.js", "codec.js"]) {
    await copyFile(join(stage, "sdk", file), join(output, "sdk", file));
  }
  await cp(join(stage, "host/ui_host_web"), join(output, "ui_host_web"), {recursive: true});
  await cp(join(cwd, "fonts"), join(output, "fonts"), {recursive: true});
  await mkdir(join(cwd, "../web"), {recursive: true});
  await rm(target, {recursive: true, force: true});
  await rename(output, target);
} finally {
  await rm(stage, {recursive: true, force: true});
}
