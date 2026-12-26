import {execFileSync} from "node:child_process";
import {copyFile, cp, mkdir, mkdtemp, rename, rm} from "node:fs/promises";
import {join, relative} from "node:path";

const cwd = import.meta.dirname;
const fonts = process.env.HIRSEL_UI_FONTS || join(cwd, "../journey-viewer/fonts");
const run = (...args) => execFileSync(process.env.HIRSEL || "hirsel", args, {cwd, stdio: "inherit"});
const stage = await mkdtemp(join(cwd, ".build-"));
const output = join(stage, "public");
try {
  run("sdk", "ts", "web", "--locked", "--target", "wasm32-unknown-unknown", "-o", relative(cwd, join(stage, "sdk")));
  run("assets", "export", "web", "--frozen", "--from", "ui_host_web", "--output", relative(cwd, join(stage, "host")));
  await mkdir(join(output, "fonts"), {recursive: true});
  await mkdir(join(output, "sdk"));
  for (const file of ["compute.wasm", "index.js", "codec.js"]) {
    await copyFile(join(stage, "sdk", file), join(output, "sdk", file));
  }
  for (const file of ["Geist-Regular.ttf", "Geist-SemiBold.ttf", "OFL.txt"]) {
    await copyFile(join(fonts, file), join(output, "fonts", file));
  }
  for (const file of ["index.html", "page.css", "app.js"]) {
    await copyFile(join(cwd, "web", file), join(output, file));
  }
  await copyFile(process.env.KELD_INVITATION_ENTRY || join(cwd, "web/entry.js"), join(output, "entry.js"));
  await cp(join(stage, "host/ui_host_web"), join(output, "ui_host_web"), {recursive: true});
  const target = join(cwd, "dist");
  await rm(target, {recursive: true, force: true});
  await rename(output, target);
} finally {
  await rm(stage, {recursive: true, force: true});
}
