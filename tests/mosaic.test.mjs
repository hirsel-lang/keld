import {test} from "node:test";
import {spawnSync} from "node:child_process";
import {createPrivateKey, createPublicKey} from "node:crypto";
import {mkdtemp, readFile, readdir, rm, stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import assert from "node:assert/strict";
import {setImmediate as settle} from "node:timers/promises";
import {CELLS, KEEP, Session} from "../mosaic/web/model.js";

const pixel = {at: 0, from: 0, to: 4};
const some = value => ({tag: "Some", value});
const none = {tag: "None"};
function row(id, request, pixels, undoes = none) {
  return {key: BigInt(id), value: some({
    version: BigInt(id + 1), device: "tablet", request, pixels, undoes, undone_by: none,
  })};
}

function tablet(beforeLoss) {
  const calls = [], notices = [];
  let serial = 0;
  const session = new Session({
    state: () => "open",
    async call(name, args) {
      calls.push(name);
      if (calls.length === 1) beforeLoss(session, args);
      throw Object.assign(new Error("lost reply"), {code: "unknown_outcome"});
    },
  }, {device: "tablet", random: n => new Uint8Array(n).fill(++serial)});
  session.subscribe(event => { if (event.type === "notice") notices.push(event.text); });
  return {session, calls, notices};
}

test("a lost paint reply after history eviction cannot repaint a cell restored by another artist", async () => {
  const {session, calls, notices} = tablet((s, args) => {
    s.onStrokes([row(0, args.request, args.pixels)]);
    // The paint is now outside the server's deduplication window. The
    // original guard would pass again because another artist erased it.
    s.onStrokes(Array.from({length: KEEP}, (_, i) => row(i + 1, new Uint8Array(16).fill(i + 2),
      i === 0 ? [{at: 0, from: 4, to: 0}] : [{at: i, from: 0, to: 2}])));
    const cells = new Uint8Array(CELLS);
    cells.fill(2, 1, KEEP);
    s.onBoard([{key: "main", value: some({version: BigInt(KEEP + 1), cells})}]);
  });
  session.paint([pixel]);
  await settle();
  assert.deepEqual(calls, ["paint"]);
  assert.equal(session.display()[0], 0);
  assert.equal(session.pending(), 0);
  assert.match(notices.at(-1), /unconfirmed/i);
});

test("a matching subscribed stroke settles a lost reply once, even before the board advances", async () => {
  const {session, calls, notices} = tablet((s, args) => s.onStrokes([row(0, args.request, args.pixels)]));
  session.paint([pixel]);
  await settle();
  assert.deepEqual(calls, ["paint"]);
  assert.deepEqual(session.mine, [0]);
  assert.equal(session.pending(), 0);
  assert.equal(session.display()[0], 4);
  assert.deepEqual(notices, []);
});

test("a remote undo arriving before the reply keeps the original stroke off the undo stack", async () => {
  const {session, calls} = tablet((s, args) => {
    const painted = row(0, args.request, args.pixels);
    painted.value.value.undone_by = some(1n);
    s.onStrokes([painted, row(1, new Uint8Array(16), [{at: 0, from: 4, to: 0}], some(0n))]);
    s.onBoard([{key: "main", value: some({version: 2n, cells: new Uint8Array(CELLS)})}]);
  });
  session.paint([pixel]);
  await settle();
  assert.deepEqual(calls, ["paint"]);
  assert.equal(session.undoLast(), false);
  assert.equal(session.display()[0], 0);
});

test("an unrelated stroke with the same id cannot confirm an undo", async () => {
  const {session, calls, notices} = tablet((s, args) =>
    s.onStrokes([row(1, args.request, [{at: 0, from: 4, to: 0}])]));
  session.onStrokes([row(0, new Uint8Array(16), [pixel])]);
  session.undo(0);
  await settle();
  assert.deepEqual(calls, ["undo"]);
  assert.deepEqual(session.redos, []);
  assert.match(notices.at(-1), /unconfirmed/i);
});

test("each Mosaic installation has fresh trust and identical Place sources", async t => {
  const root = await mkdtemp(join(tmpdir(), "mosaic-install-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const keys = new Set();
  for (const name of ["ada", "ben"]) {
    const dir = join(root, name);
    const stage = () => spawnSync(process.execPath, ["tests/mosaic.live.mjs", "stage", dir], {
      cwd: new URL("../", import.meta.url), encoding: "utf8", timeout: 5000,
    });
    const run = stage();
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual((await readdir(join(dir, "ws"))).sort(), ["app.hirsel", "hirsel.hdata", "hirsel.lock", "place"]);
    assert.deepEqual(await readFile(join(dir, "ws/app.hirsel")), await readFile(new URL("../mosaic/app.hirsel", import.meta.url)));
    for (const entry of await readdir(join(dir, "ws/place"))) {
      assert.deepEqual(await readFile(join(dir, "ws/place", entry)),
        await readFile(new URL("../mosaic/place/" + entry, import.meta.url)));
    }
    const file = join(dir, "key.json");
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const saved = await readFile(file, "utf8");
    const privateKey = createPrivateKey({key: JSON.parse(saved), format: "jwk"});
    const {x} = createPublicKey(privateKey).export({format: "jwk"});
    keys.add(x);
    assert.deepEqual(JSON.parse(await readFile(join(dir, "artist.json"), "utf8")),
      {keys: [{kty: "OKP", crv: "Ed25519", alg: "EdDSA", x}]});
    assert.notEqual(stage().status, 0);
    assert.equal(await readFile(file, "utf8"), saved);
  }
  assert.equal(keys.size, 2);
});
