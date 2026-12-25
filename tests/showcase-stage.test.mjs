import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync, spawnSync} from "node:child_process";
import {createPrivateKey, createPublicKey} from "node:crypto";
import {mkdtemp, readFile, readdir, rm, stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";

const repo = resolve(import.meta.dirname, "..");
const hirsel = process.env.HIRSEL || "hirsel";
const mode = async path => (await stat(path)).mode & 0o777;
const constant = (source, name) => JSON.parse(source.match(new RegExp(`pub const ${name}: String = (".*")`))[1]);

const showcases = [
  {script: "essentials", trust: "dev/codebase/place/trust.hirsel", origins: ["http://inbox.localhost", "http://surface.localhost"]},
  {script: "mosaic", trust: "mosaic/place/trust.hirsel", origins: ["http://mosaic.localhost"]},
];

for (const {script, trust, origins} of showcases) {
  test(script + " stages a private Place trusting only its own fresh key and page origins", async t => {
    const root = await mkdtemp(join(tmpdir(), "hirsel-showcase-"));
    t.after(() => rm(root, {recursive: true, force: true}));
    const committed = await readFile(join(repo, trust), "utf8");
    const stage = dir => spawnSync(process.execPath, [join(repo, "tests", script + ".live.mjs"), "stage", dir], {encoding: "utf8"});
    const seen = new Set();
    for (const name of ["one", "two"]) {
      const dir = join(root, name);
      const run = stage(dir);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(await mode(dir), 0o700);
      assert.equal(await mode(join(dir, "key.json")), 0o600);
      const pinned = await readFile(join(dir, "ws/place/trust.hirsel"), "utf8");
      const {keys} = JSON.parse(constant(pinned, "ISSUER_JWKS"));
      const key = createPrivateKey({key: JSON.parse(await readFile(join(dir, "key.json"), "utf8")), format: "jwk"});
      const {x} = createPublicKey(key).export({format: "jwk"});
      assert.deepEqual(keys, [{kty: "OKP", crv: "Ed25519", alg: "EdDSA", x}]);
      assert.deepEqual(JSON.parse(pinned.match(/trusted_origins\(\) -> List\[String\] \{\s*(\[.*\])/)[1]), origins);
      seen.add(x);
    }
    assert.equal(seen.size, 2);
    // A second stage never replaces the key of an existing one.
    const before = await readFile(join(root, "one/key.json"), "utf8");
    assert.notEqual(stage(join(root, "one")).status, 0);
    assert.equal(await readFile(join(root, "one/key.json"), "utf8"), before);

    assert.equal(await readFile(join(repo, trust), "utf8"), committed);
    assert.deepEqual(JSON.parse(constant(committed, "ISSUER_JWKS")), {keys: []});
    if (script !== "essentials") return;
    for (const sample of ["sample-v1", "sample-v2", "sample-v3"]) {
      const dir = join(root, "one", sample);
      execFileSync(hirsel, ["fmt", "--check", dir]);
      execFileSync(hirsel, ["fmt", "--check", "--data", join(dir, "hirsel.hdata")]);
      const listed = [...(await readFile(join(dir, "hirsel.hdata"), "utf8")).matchAll(/"([^"]+\.hirsel)"/g)].map(m => m[1]);
      assert.deepEqual((await readdir(dir)).filter(name => name.endsWith(".hirsel")), listed);
    }
  });
}
