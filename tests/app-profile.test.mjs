import test from "node:test";
import assert from "node:assert/strict";
import {connections, renewable, start} from "../dev/bindings/start.js";

const browser = "https://agents.test";
const issue = (aud, sub, nonce = "one") => "e30." + Buffer.from(JSON.stringify({
  iss: "keld", aud, sub, exp: Math.floor(Date.now() / 1000) + 60,
})).toString("base64url") + "." + nonce;
function input(nonce) {
  return {
    version: 1, app: "conversation", browser,
    home: "https://home.test/", accountsView: "https://billing.test/",
    accounts: {url: "wss://account-service.test/hirsel", token: issue("accounts", "viewer", nonce)},
    agent: {url: "wss://manager.test/hirsel", token: issue("agent", "personal", nonce)},
  };
}
const parse = x => connections(x, "conversation", browser);
const forbidden = {code: "forbidden"};
const invalid = {code: "invalid"};

test("Agents can see the allowance, never administer it or receive a project token", () => {
  const valid = parse(input());
  assert.equal(valid.agent.sub, "personal");
  assert.equal(valid.accounts.sub, "viewer");
  assert.equal(valid.providerReady, false);
  assert.equal(valid.forkReady, false);
  assert.equal(parse({...input(), forkReady: true}).forkReady, true);
  for (const edit of [
    p => {p.accounts.token = issue("accounts", "owner");},
    p => {p.agent.token = issue("accounts", "viewer");},
    p => {p.agent.access = "legacy";},
    p => {p.forkReady = "true";},
    p => {p.codebase = p.agent;},
    p => {p.agent.url = p.accounts.url;},
    p => {p.agent.url = "wss://agents.test/hirsel";},
    p => {p.accountsView = "https://billing.test/#secret";},
    p => {p.home = "https://agents.test/";},
    p => {p.browser = "https://other.test";},
  ]) {
    const p = input();
    edit(p);
    assert.throws(() => parse(p), forbidden);
  }
});

test("an account owner file is exclusive to Accounts", () => {
  const p = {version: 1, app: "accounts", browser, providerReady: true,
    accounts: {url: "wss://billing.test/hirsel", token: issue("accounts", "owner")}};
  const result = connections(p, "accounts", browser);
  assert.equal(result.accounts.sub, "owner");
  assert.equal(result.providerReady, true);
  assert.throws(() => parse(p), forbidden);
  assert.throws(() => connections({...p, agent: input().agent}, "accounts", browser), forbidden);
  assert.throws(() => connections({...p, providerReady: "true"}, "accounts", browser), forbidden);
});

test("two simultaneous reconnects share a refresh and retain their own audiences", async () => {
  let loads = 0;
  const original = parse(input());
  const refreshed = parse(input("next"));
  const app = renewable(original, "conversation", async name => {
    assert.equal(name, "conversation");
    loads++;
    return refreshed;
  });
  const read = () => Promise.all([app.agent.token(), app.accounts.token()]);
  assert.deepEqual(await read(), [original.agent.token, original.accounts.token]);
  assert.equal(loads, 0);
  assert.deepEqual(await read(), [refreshed.agent.token, refreshed.accounts.token]);
  assert.equal(loads, 1);
});

test("renewal refuses changes to either service, role or project without sending", async () => {
  for (const edit of [
    p => {p.accounts.url = "wss://other.test/hirsel";},
    p => {p.agent.sub = "other";},
    p => {p.project = "another project";},
    p => {p.forkReady = true;},
  ]) {
    const next = parse(input("changed"));
    edit(next);
    const app = renewable(parse(input()), "conversation", async () => next);
    await app.agent.token();
    await assert.rejects(app.agent.token(), forbidden);
  }
});

test("a distinct opted-in app connects with exact validated metadata and no implicit Keld authority", async () => {
  const notesOrigin = "http://notes-ui.localhost:5000";
  const notesView = {app: "notes", subject: "writer"};
  const makeNotes = (nonce = "one") => ({
    version: 1, app: "notes", browser: notesOrigin, home: "http://home.localhost:5000/",
    notes: {url: "ws://n1.localhost:5000/hirsel", token: issue("notes", "writer", nonce)},
  });
  const valid = connections(makeNotes(), notesView, notesOrigin);
  assert.equal(valid.notes.sub, "writer");
  assert.equal(valid.notes.url, "ws://n1.localhost:5000/hirsel");
  assert.equal(valid.home, "http://home.localhost:5000/");
  assert.equal(valid.providerReady, false);

  const hyphenOrigin = "https://field-notes.test";
  const hyphenView = {app: "field-notes", subject: "editor_1"};
  const hyphen = connections({
    version: 1, app: "field-notes", browser: hyphenOrigin,
    "field-notes": {url: "wss://fn1.test/hirsel", token: issue("field-notes", "editor_1")},
  }, hyphenView, hyphenOrigin);
  assert.equal(hyphen["field-notes"].sub, "editor_1");

  const mosaicOrigin = "https://mosaic.test";
  const mosaic = connections({
    version: 1, app: "mosaic", browser: mosaicOrigin,
    mosaic: {url: "wss://m1.test/hirsel", token: issue("mosaic", "artist")},
  }, {app: "mosaic", subject: "artist"}, mosaicOrigin);
  assert.equal(mosaic.mosaic.sub, "artist");

  // Opt-in apps are never hardcoded as bare strings, and invalid/reserved descriptors are refused.
  for (const badView of [
    "mosaic", "notes", "dev", "loops", "", null, [],
    {app: "notes"},
    {app: "notes", subject: "writer", services: ["agent"]},
    {app: "accounts", subject: "owner"},
    {app: "conversation", subject: "personal"},
    {app: "hub", subject: "admin"},
    {app: "codebase", subject: "owner"},
    {app: "notes-place", subject: "writer"},
    {app: "notes-program", subject: "writer"},
    {app: "../notes", subject: "writer"},
    {app: "Notes", subject: "writer"},
    {app: "notes", subject: "bad subject"},
    {app: "notes", subject: ""},
  ]) {
    assert.throws(() => connections(makeNotes(), badView, notesOrigin), forbidden, JSON.stringify(badView));
  }

  // Non-canonical or insecure origins are refused.
  for (const badOrigin of [
    "http://notes.example.org", "https://notes.test/", "https://notes.test:443", "null", "file:///tmp",
  ]) {
    assert.throws(() => connections({...makeNotes(), browser: badOrigin}, notesView, badOrigin), forbidden, badOrigin);
  }

  // Wrong audience, wrong subject, extra core links/flags, extra services, shared hosts and wrong paths are refused.
  for (const edit of [
    p => {p.notes.token = issue("notes", "owner");},
    p => {p.notes.token = issue("mosaic", "writer");},
    p => {p.notes.token = issue("agent", "personal");},
    p => {p.notes.url = "ws://notes-ui.localhost:5000/hirsel";},
    p => {p.notes.url = "ws://n1.localhost:5000/other";},
    p => {p.notes.extra = "no";},
    p => {p.notes = null;},
    p => {p.agent = input().agent;},
    p => {p.accounts = input().accounts;},
    p => {p.accountsView = "https://billing.test/";},
    p => {p.conversationView = "https://agents.test/";},
    p => {p.surfaceView = "https://dev.test/";},
    p => {p.project = "Keld";},
    p => {p.forkReady = true;},
    p => {p.providerReady = true;},
    p => {p.home = "http://n1.localhost:5000/";},
    p => {p.browser = "http://other.localhost:5000";},
  ]) {
    const p = makeNotes();
    edit(p);
    assert.throws(() => connections(p, notesView, notesOrigin), forbidden);
  }

  // Renewal works for a registered opt-in app and refuses any change in URL or subject.
  const refreshed = connections(makeNotes("next"), notesView, notesOrigin);
  let loads = 0;
  const live = renewable(valid, notesView, async name => {
    assert.equal(name, "notes");
    loads++;
    return refreshed;
  });
  assert.equal(await live.notes.token(), valid.notes.token);
  assert.equal(loads, 0);
  assert.equal(await live.notes.token(), refreshed.notes.token);
  assert.equal(loads, 1);

  for (const edit of [
    p => {p.notes.url = "ws://other.localhost:5000/hirsel";},
    p => {p.notes.sub = "owner";},
  ]) {
    const changed = connections(makeNotes("changed"), notesView, notesOrigin);
    edit(changed);
    const r = renewable(valid, notesView, async () => changed);
    await r.notes.token();
    await assert.rejects(r.notes.token(), forbidden);
  }
});

test("start validates registered view metadata, matching data-app and exact SDK keys", async () => {
  const origin = "http://notes-ui.localhost:5000";
  const makeEnv = (dataset, sessionBody) => {
    const root = {
      children: [],
      replaceChildren(...nodes) { this.children = nodes; },
      prepend(node) { this.children.unshift(node); node.isConnected = true; },
    };
    const makeEl = tag => ({
      tag, attrs: {}, children: [], isConnected: false, textContent: "",
      setAttribute(k, v) { this.attrs[k] = v; },
      append(...nodes) { this.children.push(...nodes); },
      addEventListener() {},
    });
    const prev = {
      document: globalThis.document,
      window: globalThis.window,
      location: globalThis.location,
      fetch: globalThis.fetch,
    };
    globalThis.document = {
      documentElement: {dataset},
      querySelector: sel => (sel === "#app" ? root : null),
      createElement: makeEl,
    };
    globalThis.window = {addEventListener() {}};
    globalThis.location = {origin};
    globalThis.fetch = async (url, opts) => {
      assert.equal(url, "./session.json");
      assert.equal(opts.headers["X-Keld-App"], dataset.app);
      return {ok: true, json: async () => sessionBody};
    };
    return {
      root,
      restore() { Object.assign(globalThis, prev); },
    };
  };

  const session = {
    version: 1, app: "notes", browser: origin,
    notes: {url: "ws://n1.localhost:5000/hirsel", token: issue("notes", "writer")},
  };
  const fakeSdk = {stub: []};
  let mounted = null;
  let env = makeEnv({app: "notes", personal: "true"}, session);
  try {
    await start(
      async (root, profile, sdk) => { mounted = {root, profile, sdk}; },
      async () => ({app: "notes", subject: "writer", load: async () => ({notes: fakeSdk})}),
    );
    assert.ok(mounted);
    assert.equal(mounted.profile.notes.sub, "writer");
    assert.deepEqual(Object.keys(mounted.sdk), ["notes"]);
    assert.equal(mounted.sdk.notes, fakeSdk);
  } finally { env.restore(); }

  // Mismatched data-app, missing load, or invalid descriptor refuse before mounting.
  for (const [dataset, register] of [
    [{app: "mosaic", personal: "true"}, async () => ({app: "notes", subject: "writer", load: async () => ({notes: fakeSdk})})],
    [{personal: "true"}, async () => ({app: "notes", subject: "writer", load: async () => ({notes: fakeSdk})})],
    [{app: "notes", personal: "true"}, async () => ({app: "notes", subject: "writer"})],
    [{app: "hub", personal: "true"}, async () => ({app: "hub", subject: "admin", load: async () => ({hub: fakeSdk})})],
  ]) {
    let called = false;
    env = makeEnv(dataset, session);
    try {
      await assert.rejects(start(async () => { called = true; }, register), invalid);
      assert.equal(called, false);
    } finally { env.restore(); }
  }

  // A tampered loader returning an extra SDK service fails and never mounts the app.
  let called = false;
  env = makeEnv({app: "notes", personal: "true"}, session);
  try {
    await start(
      async () => { called = true; },
      async () => ({app: "notes", subject: "writer", load: async () => ({notes: fakeSdk, agent: {}})}),
    );
    assert.equal(called, false);
    assert.match(env.root.children[0].textContent, /registered services/);
  } finally { env.restore(); }
});

test("Essentials profiles have independent origins and explicit Codebase authority", () => {
  const appProfile = (app, role = "reader:dev") => ({
    app, browser: "https://" + app + ".keld.test", project: "Keld", version: 1,
    codebase: {url: "wss://source.keld.test/hirsel", token: issue("codebase", role)},
  });
  const forApp = (p, view = p.app) => connections(p, view, p.browser);
  const inbox = {...appProfile("inbox"), surfaceView: "https://surface.keld.test"};
  assert.equal(forApp(inbox).surfaceView, "https://surface.keld.test/");
  assert.equal(forApp(inbox).codebase.sub, "reader:dev");
  assert.equal(forApp(appProfile("surface", "owner")).codebase.sub, "owner");
  assert.equal(forApp({...appProfile("surface"), conversationView: "https://conversation.keld.test"}).conversationView,
    "https://conversation.keld.test/");
  for (const bad of [appProfile("inbox", "owner"), appProfile("surface", "agent:project"),
    {...inbox, project: ""}, {...inbox, agent: input().agent}, {...inbox, browser: inbox.surfaceView},
    {...inbox, surfaceView: "https://source.keld.test"}, {...inbox, surfaceView: "https://surface.keld.test/#private"},
    {...appProfile("surface"), accounts: input().accounts}, {...input(), app: "agents"}]) {
    assert.throws(() => forApp(bad), forbidden);
  }
  assert.throws(() => forApp(inbox, "surface"), forbidden);
  assert.throws(() => forApp({...input(), devView: "https://dev.keld.test"}), forbidden);
});
