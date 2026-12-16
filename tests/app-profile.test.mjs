import test from "node:test";
import assert from "node:assert/strict";
import {connections, renewable} from "../dev/bindings/start.js";

const browser = "https://agents.test";
const issue = (aud, sub, nonce = "one") => "e30." + Buffer.from(JSON.stringify({
  iss: "hirsel-os", aud, sub, exp: Math.floor(Date.now() / 1000) + 60,
})).toString("base64url") + "." + nonce;
function input(nonce) {
  return {
    version: 1, app: "agents", browser,
    home: "https://home.test/", accountsView: "https://billing.test/",
    accounts: {url: "wss://account-service.test/hirsel", token: issue("accounts", "viewer", nonce)},
    agent: {url: "wss://manager.test/hirsel", token: issue("agent", "personal", nonce)},
  };
}
const parse = x => connections(x, "agents", browser);
const forbidden = {code: "forbidden"};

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
});

test("two simultaneous reconnects share a refresh and retain their own audiences", async () => {
  let loads = 0;
  const original = parse(input());
  const refreshed = parse(input("next"));
  const app = renewable(original, "agents", async name => {
    assert.equal(name, "agents");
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
    const app = renewable(parse(input()), "agents", async () => next);
    await app.agent.token();
    await assert.rejects(app.agent.token(), forbidden);
  }
});
