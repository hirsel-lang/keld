// The installed product, end to end, on the Hirsel found at HIRSEL or on PATH.
//
//   npm ci && npm ci --prefix tests/journey-browser
//   Build the native driver as described in journey/README.md.
//   node tests/acceptance.mjs
//   node tests/acceptance.mjs scene draw 42
//
// Every lane runs and reports, whatever the others do. A step that cannot run is a
// failure. Exit 0 means the whole journey passed.
//
// `node tests/acceptance.mjs LANE...` runs only those lanes and can never exit 0.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createWriteStream, existsSync, readFileSync, readdirSync, readlinkSync} from "node:fs";
import {cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {homedir, tmpdir} from "node:os";
import {join, relative, resolve, sep} from "node:path";

const repo = resolve(import.meta.dirname, "..");
const hirsel = process.env.HIRSEL || "hirsel";
const env = {
  ...process.env, HIRSEL: hirsel, HIRSEL_MAX_JOBS: process.env.HIRSEL_MAX_JOBS || "2",
  CHROME: process.env.CHROME || resolve(homedir(), ".local/share/hirsel-browser/current/chrome"),
};
const minutes = n => n * 60_000;
const driver = join(repo, "out/keld-journey");
const chosen = process.argv.slice(2);
if (["run", "scene", "replay", "reduce", "probe"].includes(chosen[0])) {
  const native = spawn(driver, chosen, {cwd: repo, env, stdio: "inherit"});
  const status = await new Promise(resolve => {
    native.once("error", () => {
      console.error("Could not start out/keld-journey. Build it using journey/README.md.");
      resolve(2);
    });
    native.once("close", code => resolve(code ?? 1));
  });
  process.exit(status);
}
const running = new Set();
let stage;

const signal = (child, name) => { try { process.kill(-child.pid, name); } catch (e) { if (e.code !== "ESRCH") throw e; } };

// Each command leads its own process group, so stopping it stops what it started.
function start(lane, command, args, cwd) {
  const child = spawn(command, args, {cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"]});
  running.add(child);
  const log = createWriteStream(join(stage, lane + ".log"), {flags: "a"});
  log.write(`\n$ cd ${cwd} && ${command} ${args.join(" ")}\n`);
  child.text = {stdout: "", stderr: ""};
  for (const name of ["stdout", "stderr"]) {
    child[name].setEncoding("utf8");
    child[name].on("data", part => { child.text[name] += part; log.write(part); });
  }
  child.done = new Promise((ok, fail) => {
    child.on("error", fail);
    child.on("close", (status, stopped) => ok({status, stopped}));
  }).finally(() => { running.delete(child); log.end(); });
  child.done.catch(() => {});
  return child;
}

function within(promise, ms, what) {
  let timer;
  return Promise.race([promise, new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Error(`${what} took longer than ${ms / 1000} s`)), ms);
  })]).finally(() => clearTimeout(timer));
}

const tail = ({stdout, stderr}) => (stderr.trim() || stdout.trim()).split("\n").slice(-12).map(l => l.slice(0, 400)).join("\n");

async function run(lane, command, args, {cwd = repo, limit = minutes(15), refuses} = {}) {
  const what = [command === hirsel ? "hirsel" : command === process.execPath ? "node" : command, ...args].join(" ");
  const child = start(lane, command, args, cwd);
  try {
    const {status, stopped} = await within(child.done, limit, what);
    if (refuses) {
      assert.ok(status !== 0 && !stopped, `${what} should have been refused`);
      assert.match(child.text.stderr, refuses, what + " was refused for another reason:\n" + tail(child.text));
    } else if (status !== 0) {
      throw new Error(`${what}: ${stopped ? "stopped by " + stopped : "exit " + status}\n${tail(child.text)}`);
    }
  } finally {
    signal(child, "SIGKILL");
  }
  return child.text.stdout;
}

const inside = (root, path) => path === root || path.startsWith(root + sep);

// Processes still working inside the private stage, which only this command uses.
function strays(root = stage) {
  const found = [];
  for (const pid of readdirSync("/proc").filter(name => /^\d+$/.test(name))) {
    try {
      if (inside(root, readlinkSync(`/proc/${pid}/cwd`))) found.push([Number(pid), readFileSync(`/proc/${pid}/comm`, "utf8").trim()]);
    } catch { /* exited, or belongs to another user */ }
  }
  return found;
}

// One Place under `hirsel dev`, on the store its earlier starts left behind.
async function serve(lane, dir) {
  const child = start(lane, hirsel, ["dev", "ws/place", "--port", "0", "--no-reload"], dir);
  const address = new Promise(ok => child.stdout.on("data", () => {
    const line = child.text.stdout.match(/^hirsel dev listen service=public address=(127\.0\.0\.1:\d+) /m);
    if (line) ok(line[1]);
  }));
  const ended = child.done.then(({status, stopped}) => {
    throw new Error(`hirsel dev ended before serving: ${stopped ?? "exit " + status}\n${tail(child.text)}`);
  });
  ended.catch(() => {});
  let bound;
  try {
    bound = await within(Promise.race([address, ended]), minutes(20), "hirsel dev");
  } catch (error) {
    signal(child, "SIGKILL");
    throw error;
  }
  return {
    url: `ws://${bound}/hirsel`,
    async stop() {
      child.kill("SIGTERM");
      const {status, stopped} = await within(child.done, minutes(1), "stopping hirsel dev");
      assert.equal(stopped ?? status, 0, "hirsel dev did not stop cleanly\n" + tail(child.text));
      assert.deepEqual(strays(dir), [], "hirsel dev left processes behind");
    },
    async crash() {
      signal(child, "SIGKILL");
      await within(child.done, minutes(1), "killing hirsel dev");
    },
  };
}

// Stage, generate the client, drive the real pages, then come back from a clean stop
// and from a kill that follows an acknowledged write.
async function installed(lane, script, sdk) {
  if (!existsSync(env.CHROME)) throw new Error("Set CHROME to a sandbox-capable Chromium.");
  await import("playwright-core");
  const dir = join(stage, lane);
  const live = (...args) => run(lane, process.execPath, [join(repo, "tests", script), ...args]);
  await live("stage", dir);
  await run(lane, hirsel, ["lock", "ws", "--offline"], {cwd: dir});
  await mkdir(join(dir, "web/sdk"), {recursive: true});
  const generated = run(lane, hirsel, ["sdk", "ts", "ws/place", "--frozen", "--browser-only", "--output", "web/sdk/" + sdk], {cwd: dir});
  const session = async (end, mode, ...rest) => {
    const [client, started] = await Promise.allSettled([generated, serve(lane, dir)]);
    if (started.status === "rejected") throw started.reason;
    const place = started.value;
    try {
      if (client.status === "rejected") throw client.reason;
      await live(mode, dir, place.url, ...rest);
    } catch (error) {
      await place.crash();
      throw error;
    }
    await place[end]();
  };
  await session("stop", "drive", join(stage, "shots"));
  await session("crash", "verify");
  await session("stop", "verify");
}

// The frozen archive in a store of its own, shared by the lanes that resolve from it.
let home;
let imported;
const frozen = () => imported ??= (async () => {
  await mkdir(join(repo, ".hirsel"), {recursive: true});
  home = await mkdtemp(join(repo, ".hirsel/acceptance-"));
  const store = relative(repo, join(home, "store"));
  await run("archive", hirsel, ["vendor", "import", ".", "--archive", "vendor/keld.hpkg-set", "--package-store", store]);
  return ["--frozen", "--package-store", store];
})();

async function files(root) {
  const found = {};
  for (const entry of await readdir(root, {recursive: true, withFileTypes: true})) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    found[relative(root, path)] = await readFile(path, "utf8");
  }
  return found;
}

const lanes = {
  async journey() {
    if (!existsSync(driver)) throw new Error("Build out/keld-journey using journey/README.md.");
    console.log((await run("journey", driver, ["run"], {limit: minutes(80)})).trim());
  },

  // The archive alone resolves both Apps, and they ask for exactly the authority reviewed here.
  async frozen() {
    const archive = await frozen();
    const inspect = async app => JSON.parse(await run("frozen", hirsel, ["inspect", app, ...archive, "--json"])).result;
    for (const [app, selected, created] of [
      ["headless.hirsel", ["hub"], {apps: ["hub", 8, "packed"]}],
      ["app.hirsel", ["conversation", "hub", "inbox", "surface"], {
        accounts: ["hub", 1, "process"], agents: ["hub", 1, "process"], apps: ["hub", 8, "packed"],
        compilers: ["hub", 1, "process"], sessions: ["agents", 4096, "packed"],
      }],
    ]) {
      const found = await inspect(app);
      const rows = kind => found.release.configuration.filter(row => row.kind === kind);
      assert.deepEqual(found.selected.map(row => row.key ?? row).sort(), selected, app + " members");
      assert.deepEqual(Object.fromEntries(rows("Create").map(row =>
        [row.peer || row.slot, [row.key, row.amount, rows("Rooms").find(room => room.key === (row.peer || row.slot))?.value]])),
      created, app + " created Places");
      const holding = pattern => Object.entries(found.requested_grants)
        .filter(([, grants]) => grants.some(grant => pattern.test(grant))).map(([key]) => key).sort();
      const composed = app === "app.hirsel";
      assert.deepEqual(holding(/^Places/), composed ? ["agents", "hub"] : ["hub"], app + " creation authority");
      assert.deepEqual(holding(/^(Net|Secret)/), composed ? ["agents", "sessions"] : [], app + " network and secrets");
      assert.deepEqual(Object.entries(found.grant_resolution).filter(([, [state]]) => state !== "Resolved"), [],
        app + " has unresolved grants");
    }
  },

  // A local edit survives a supplier update that is reviewed, refused when stale, then accepted.
  async customization() {
    const dir = join(stage, "customization");
    await cp(join(repo, "tests/customize"), dir, {recursive: true});
    const command = (cwd, ...args) => run("customization", hirsel, args, {cwd});
    for (const release of ["release-v1", "release-v2"]) {
      await command(dir, "lock", release, "--offline");
      await command(dir, "test", "--all", release, "--offline", "-j", "2");
      await rm(join(dir, release, "hirsel.lock"));
    }
    await command(dir, "update", "--customize", "release-v1", "--checks", "checks", "-o", "mine");
    const mine = join(dir, "mine");
    const card = join(mine, "source/card.hirsel");
    const supplied = await readFile(card, "utf8");
    assert.ok(supplied.includes('"Hello!"'));
    await writeFile(card, supplied.replace('"Hello!"', '"Welcome!"'));
    const checks = await files(join(mine, "consumer"));
    await command(mine, "test", "--all", "consumer", "--offline", "-j", "2");

    await command(mine, "update", "--incoming", "../release-v2", "--plan");
    const {result: review} = JSON.parse(
      await command(mine, "update", "--incoming", "../release-v2", "--try", "-o", "../review", "--json"));
    assert.equal(review.state, "checked", review.next);
    assert.ok(review.checks_ran && review.trials.length && review.trials.every(trial => trial.passed));
    assert.deepEqual(review.unresolved, []);
    assert.deepEqual(review.observations.map(seen => seen.input).sort(),
      JSON.parse(await readFile(join(dir, "checks/cases.json"), "utf8")).sort());
    assert.ok((await command(mine, "update", "--review", "../review")).includes(review.digest));

    const accept = draft => ["update", "--incoming", "../release-v2", "--draft", draft, "--accept", review.digest, "-o", "../next"];
    await cp(join(dir, "review"), join(dir, "altered"), {recursive: true});
    const altered = join(dir, "altered/source/card.hirsel");
    await writeFile(altered, (await readFile(altered, "utf8")).replace('"Welcome!"', '"Welcome back!"'));
    await run("customization", hirsel, accept("../altered/source"), {cwd: mine, refuses: /The proposal is stale/});
    assert.ok(!existsSync(join(dir, "next")), "a stale review still wrote its result");

    await command(mine, ...accept("../review/source"));
    const next = await files(join(dir, "next"));
    const release = await readFile(join(dir, "release-v2/card.hirsel"), "utf8");
    assert.equal(next["source/card.hirsel"], release.replace('"Hello!"', '"Welcome!"'));
    assert.deepEqual(await files(join(dir, "next/consumer")), checks);
    await command(join(dir, "next"), "test", "--all", "consumer", "--offline", "-j", "2");
  },

  essentials: () => installed("essentials", "essentials.live.mjs", "codebase"),
  mosaic: () => installed("mosaic", "mosaic.live.mjs", "mosaic"),

  // The proposal in `essentials` comes from an owner's client. The real one starts in
  // Conversation, which needs the services below and a session driven by a model.
  async conversation() {
    for (const service of ["agents/session", "agents/manager", "accounts/place"]) {
      await run("conversation", hirsel, ["check", service, ...await frozen()]);
    }
    throw new Error("No driver takes a proposal from the Conversation page to Inbox yet");
  },
};

const unknown = chosen.filter(name => !Object.hasOwn(lanes, name));
if (unknown.length) {
  console.error(`Unknown lane ${unknown.join(", ")}. Lanes: ${Object.keys(lanes).join(", ")}`);
  process.exit(2);
}

stage = await mkdtemp(join(tmpdir(), "keld-acceptance-"));
const clean = async () => {
  for (const child of running) signal(child, "SIGKILL");
  const left = strays();
  for (const [pid] of left) { try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ } }
  if (home) await rm(home, {recursive: true, force: true});
  await rm(stage, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
  return left;
};
for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => clean().finally(() => process.exit(130)));

const names = Object.keys(lanes).filter(name => !chosen.length || chosen.includes(name));
const failures = [];
let left;
try {
  console.log((await run("version", hirsel, ["--version"])).trim());
  const queue = [...names];
  // Two lanes at a time: each already uses HIRSEL_MAX_JOBS workers, and one browser.
  await Promise.all([0, 1].map(async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const began = Date.now();
      let failure;
      try { await lanes[name](); } catch (error) { failure = error; failures.push(name); }
      console.log(`${failure ? "FAIL" : "pass"} ${name} (${Math.round((Date.now() - began) / 1000)} s)`);
      if (failure) console.log(String(failure.message).replace(/^/gm, "  "));
    }
  }));
} finally {
  left = await clean();
}
if (left.length) console.log("Left running, now killed: " + left.map(([pid, comm]) => comm + " " + pid).join(", "));
if (failures.length || left.length) {
  console.log(`Not accepted: ${failures.length} of ${names.length} lanes failed`);
  process.exit(1);
}
if (names.length !== Object.keys(lanes).length) {
  console.log("Partial run. Acceptance needs every lane.");
  process.exit(3);
}
console.log("Accepted");
