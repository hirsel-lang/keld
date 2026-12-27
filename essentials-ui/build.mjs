import {execFileSync} from "node:child_process";
import {cpSync, mkdirSync, mkdtempSync, renameSync, rmSync} from "node:fs";
import {join, relative} from "node:path";

const cwd = import.meta.dirname;
const run = (...args) => execFileSync(process.env.HIRSEL || "hirsel", args, {cwd, stdio: "inherit"});
const temp = mkdtempSync(join(cwd, ".stage-"));
try {
  run("sdk", "ts", "app", "--locked", "--target", "wasm32-unknown-unknown", "-o", relative(cwd, join(temp, "generated")));
  run("assets", "export", "app", "--from", "ui_host_web", "--output", relative(cwd, join(temp, "ui")));
  const dist = join(temp, "dist");
  mkdirSync(join(dist, "sdk"), {recursive: true});
  for (const file of ["compute.wasm", "codec.js", "index.js"]) {
    renameSync(join(temp, "generated", file), join(dist, "sdk", file));
  }
  renameSync(join(temp, "ui/ui_host_web"), join(dist, "ui_host_web"));
  cpSync(join(cwd, "fonts"), join(dist, "fonts"), {recursive: true});
  rmSync(join(cwd, "dist"), {recursive: true, force: true});
  renameSync(dist, join(cwd, "dist"));
} finally {
  rmSync(temp, {recursive: true, force: true});
}
