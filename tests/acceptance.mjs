import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {existsSync} from "node:fs";
import {cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {constants, tmpdir} from "node:os";
import {join, relative, resolve} from "node:path";
import {text} from "node:stream/consumers";

const repo = resolve(import.meta.dirname, "..");
const hirsel = process.env.HIRSEL || "hirsel";
const env = {...process.env, HIRSEL: hirsel, HIRSEL_MAX_JOBS: process.env.HIRSEL_MAX_JOBS || "2"};

async function journey(args) {
  const hosts = join(repo, "out/journey-hosts");
  const child = spawn(join(repo, "out/keld-journey"), args, {
    cwd: repo, stdio: "inherit", env: existsSync(hosts) ? {KELD_HOSTS: hosts, ...env} : env,
  });
  try {
    const [code, signal] = await once(child, "close");
    return code ?? 128 + constants.signals[signal];
  } catch {
    console.error("Could not start out/keld-journey. Build it using journey/README.md.");
    return 2;
  }
}

async function command(cwd, ...args) {
  const child = spawn(hirsel, args, {cwd, env, stdio: ["ignore", "pipe", "pipe"]});
  const [[code, signal], stdout, stderr] = await Promise.all([
    once(child, "close"), text(child.stdout), text(child.stderr),
  ]);
  if (signal) throw new Error(`hirsel ${args[0]} stopped by ${signal}`);
  if (code !== 0) throw new Error(`hirsel ${args[0]} exited ${code}\n${stderr.trim()}`);
  return stdout;
}

async function files(root) {
  const found = {};
  for (const entry of await readdir(root, {recursive: true, withFileTypes: true})) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    found[relative(root, path)] = await readFile(path, "utf8");
  }
  return found;
}

async function frozen(home) {
  const store = relative(repo, join(home, "store"));
  await command(repo, "vendor", "import", ".", "--archive", "vendor/keld.hpkg-set", "--package-store", store);
  const inspect = async app => JSON.parse(await command(
    repo, "inspect", app, "--frozen", "--package-store", store, "--json",
  )).result;
  for (const [app, selected, created] of [
    ["app.hirsel", ["hub", "mosaic"], {apps: ["hub", 8, "Packed"]}],
    ["essentials.hirsel", ["conversation", "hub", "inbox", "surface"], {
      accounts: ["hub", 1, "Process"], agents: ["hub", 1, "Process"], apps: ["hub", 8, "Packed"],
      compilers: ["hub", 1, "Process"], sessions: ["agents", 4096, "Packed"],
    }],
  ]) {
    const found = await inspect(app);
    const rows = kind => found.release.configuration.flatMap(({Owned}) =>
      Owned && Object.hasOwn(Owned.detail, kind) ? [[Owned.member.key, Owned.detail[kind]]] : []);
    assert.deepEqual(found.selected.slice().sort(), selected, app + " members");
    const rooms = new Map(rows("Rooms").map(([key, {allowed}]) => [key, allowed]));
    const placements = rows("Create").map(([key, {configuration, limit}]) => {
      const room = rooms.get(configuration.key);
      assert.equal(room?.length, 1, configuration.key + " room");
      return [configuration.key, [key, limit, room[0]]];
    });
    assert.equal(placements.length, Object.keys(created).length, app + " creation count");
    assert.deepEqual(Object.fromEntries(placements), created, app + " created Places");
    const composed = app === "essentials.hirsel";
    const memory = Object.fromEntries(rows("Memory").map(([key, {bytes}]) => [key, bytes]));
    assert.deepEqual(memory, composed ? {
      accounts: 1610612736,
      agents: 2147483648,
      apps: 1610612736,
      compilers: 8589934592,
      conversation: 1073741824,
      hub: 1610612736,
      inbox: 1073741824,
      sessions: 1073741824,
      surface: 1073741824,
    } : {apps: 805306368, hub: 1610612736}, app + " rolling memory ceilings");
    const holding = pattern => Object.entries(found.requested_grants)
      .filter(([, grants]) => grants.some(grant => pattern.test(grant))).map(([key]) => key).sort();
    assert.deepEqual(rows("Memory").filter(([key]) => key === "compilers").map(([, {bytes}]) => bytes),
      composed ? [8 * 1024 ** 3] : [], app + " analysis process budget");
    assert.deepEqual(holding(/^Places/), composed ? ["agents", "hub"] : ["hub"], app + " creation authority");
    assert.deepEqual(holding(/^(Net|Secret)/), composed ? ["agents", "sessions"] : [], app + " network and secrets");
    assert.deepEqual(Object.entries(found.grant_resolution).filter(([, [state]]) => state !== "Resolved"), [],
      app + " has unresolved grants");
  }
}

async function customization(dir) {
  await cp(join(repo, "tests/customize"), dir, {recursive: true});
  for (const [release, test] of [
    ["release-v1", "a_blank_name_leaves_no_dangling_comma"],
    ["release-v2", "surrounding_spaces_never_reach_the_card"],
  ]) {
    await command(dir, "lock", release, "--offline");
    await command(dir, "test", "--all", release, "--offline", "--exact", "local/greeting_card@1/greeting_card/" + test);
    await rm(join(dir, release, "hirsel.lock"));
  }
  const checkConsumer = cwd => command(cwd, "test", "--all", "consumer", "--offline",
    "--exact", "local/greeting_checks@1/greeting_checks/every_card_still_names_its_reader",
    "--exact", "local/greeting_checks@1/greeting_checks/an_unnamed_card_has_no_dangling_comma");
  await command(dir, "update", "--customize", "release-v1", "--checks", "checks", "-o", "mine");
  const mine = join(dir, "mine");
  const card = join(mine, "source/card.hirsel");
  const supplied = await readFile(card, "utf8");
  assert.ok(supplied.includes('"Hello!"'));
  await writeFile(card, supplied.replace('"Hello!"', '"Welcome!"'));
  const checks = await files(join(mine, "consumer"));
  await checkConsumer(mine);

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
  await assert.rejects(command(mine, ...accept("../altered/source")), /The proposal is stale/);
  assert.ok(!existsSync(join(dir, "next")), "a stale review still wrote its result");

  await command(mine, ...accept("../review/source"));
  const next = await files(join(dir, "next"));
  const release = await readFile(join(dir, "release-v2/card.hirsel"), "utf8");
  assert.equal(next["source/card.hirsel"], release.replace('"Hello!"', '"Welcome!"'));
  assert.deepEqual(await files(join(dir, "next/consumer")), checks);
  await checkConsumer(join(dir, "next"));
}

const args = process.argv.slice(2);
if (args.length === 1 && ["frozen", "customization"].includes(args[0])) {
  const parent = args[0] === "frozen" ? join(repo, ".hirsel") : tmpdir();
  await mkdir(parent, {recursive: true});
  const stage = await mkdtemp(join(parent, "keld-" + args[0] + "-"));
  try {
    if (args[0] === "frozen") await frozen(stage);
    else await customization(stage);
    console.log("pass", args[0]);
  } finally {
    await rm(stage, {recursive: true, force: true});
  }
} else {
  process.exitCode = await journey(args.length ? args : ["run"]);
}
