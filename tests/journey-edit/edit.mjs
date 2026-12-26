import assert from "node:assert/strict";
import {inspectLock} from "../locks.mjs";
import {checkAnalysis, frozenProposal, model, prompt, readTurn, refText, selection, source, verifyRevision} from "./evidence.mjs";
import {activate, control as button, fill, frame, role} from "../../essentials-ui/playwright.mjs";
import {allowance, inspect, site} from "./installed.mjs";

const shown = (page, name) => role(page, "status", name).or(role(page, "alert", name)).first().waitFor();
const review = (page, change) => role(page, "link", "Review " + change + " in Surface");
const caughtUp = page => shown(page, "You’re caught up. New proposals will appear here.");
const limit = 20;

async function configure(accounts, generation, previous, count) {
  await accounts.locator("#acct-model").fill(model);
  await accounts.locator("#acct-calls").fill(String(count));
  await button(accounts, "Review").click();
  const enable = button(accounts, "Confirm and enable");
  await enable.waitFor();
  await allowance(accounts, "accounts", generation, previous, previous);
  await enable.click();
  await accounts.getByText("Enabled " + count + " requests to " + model + ".", {exact: true}).waitFor();
  await allowance(accounts, "accounts", generation + 1n, 0, count);
}

function turns(chat, agent, generation) {
  let index = 0, from = 0n;
  return async (tool, args) => {
    if (!index) {
      await activate(chat, "New agent");
      await fill(chat, "Name", agent);
      await fill(chat, "Model", model);
    }
    const message = prompt(tool, args);
    assert.ok(Buffer.byteLength(message) <= 16384);
    await activate(chat, "Propose changes", "radio");
    await fill(chat, "Message", message);
    await activate(chat, index ? "Send · Propose changes" : "Start");
    await role(chat, "group", "You").last().getByText(message, {exact: true}).waitFor();
    if (!index) {
      await shown(chat, "The last run stopped: model failed");
    } else {
      await shown(chat, "Answered");
      await chat.getByText("Tool completed once.", {exact: true}).last().waitFor();
    }
    const turn = await inspect(chat, "conversation", "agent", {agent, from});
    const result = readTurn(turn, index, tool, args);
    from = turn.status.next_pos;
    if (index) await allowance(chat, "conversation", generation + 1n, index * 2, limit);
    else await allowance(chat, "conversation", generation, 1, 1);
    index++;
    return result;
  };
}

async function linkHash(page, spec, proposal) {
  const link = review(page, spec.change);
  await link.waitFor();
  await frame(page);
  const href = await link.getAttribute("data-href");
  return selection(href, spec.surface, spec.change, proposal.tip, proposal.id);
}

async function checkStorage(page) {
  assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
}

async function checkSurface(page, project, proposal, text, owner) {
  await role(page, "heading", proposal.change).waitFor();
  assert.equal(new URL(page.url()).hash, "");
  assert.equal(await page.evaluate(() => window.opener === null), true);
  const scope = await inspect(page, "surface", "codebase");
  assert.equal(scope.project, project.project);
  assert.equal(scope.url, project.url);
  assert.equal(scope.sub, owner ? "owner" : "reader:dev");
  await activate(page, "Modified " + source);
  const file = role(page, "group", source);
  await file.waitFor();
  const validation = file.getByText('Invalid("request id")', {exact: false}).first();
  for (let excerpt = 0; !await validation.count(); excerpt++) {
    assert.ok(excerpt < 4 && await button(page, "Next excerpt").count(), "request validation missing from saved diff");
    await activate(page, "Next excerpt");
  }
  await validation.waitFor();
  await file.getByText("Invalid(" + JSON.stringify(text) + ")", {exact: false}).first().waitFor();
  assert.equal(await page.getByRole("button", {name: /^(Added|Modified|Removed) /}).count(), 1);
  await checkStorage(page);
  const land = button(page, "Land proposal…");
  if (!owner) {
    assert.equal(await land.count(), 0);
    return;
  }
  await activate(page, "Land proposal…");
  await role(page, "heading", "Land #" + proposal.id + " by " + proposal.proposer + " on main?").waitFor();
  await button(page, "Cancel").waitFor();
  await button(page, "Confirm landing").waitFor();
}

async function freezeOwner(context, url) {
  const frames = [];
  let active = false;
  await context.routeWebSocket(url, socket => {
    const server = socket.connectToServer();
    server.onMessage(frame => {
      if (active) frames.push([socket, frame]);
      else socket.send(frame);
    });
  });
  return {
    freeze() { active = true; },
    release() {
      active = false;
      assert.ok(frames.length > 0);
      for (const [socket, frame] of frames.splice(0)) socket.send(frame);
    },
  };
}

export async function drive(browser, spec, report, reviewFrozen) {
  const errors = [];
  async function context() {
    const ctx = await browser.newContext({viewport: {width: 1440, height: 1000}});
    ctx.setDefaultTimeout(45000);
    ctx.on("page", page => page.on("pageerror", () => errors.push("page error")));
    return ctx;
  }
  const {agent, change} = spec;
  const accounts = await site(await context(), spec.accounts);
  assert.equal((await inspect(accounts, "accounts", "accounts")).sub, "owner");
  const start = await inspect(accounts, "accounts", "accounts", "status");
  const initial = start.status.offer.generation;
  const previous = initial === 0n ? 0 : 4;
  await allowance(accounts, "accounts", initial, previous, previous);
  const budget = initial + 1n;
  const projectContext = await context();
  const inbox = await site(projectContext, spec.inbox);
  await caughtUp(inbox);
  await checkStorage(inbox);
  const project = await inspect(inbox, "inbox", "codebase");
  assert.equal(project.sub, "reader:dev");
  assert.equal(project.surface, spec.surface);
  const observe = await site(await context(), spec.inbox);
  const read = query => inspect(observe, "inbox", "codebase", query);
  assert.equal(await read("refuse"), "refused");
  const {head: base, pending, changes} = await read("initial");
  assert.deepEqual(pending, []);
  assert.ok(!changes.includes(change));
  const before = await read({rev: base.rev, workspace: true});
  assert.deepEqual(before.head, base);
  assert.equal(before.text.split('Invalid("request id")').length, 2);
  const {roots, names} = inspectLock(Buffer.from(before.lock));
  assert.equal(roots.length, 1);
  assert.equal(names.get("@" + roots[0]), "keld.hirsel.ai/invitations@1");
  assert.ok(before.entries.some(e => e.path === "mosaic/place/invitations.hpkg" && e.kind === "file"));
  const modify = value => before.text.replace('Invalid("request id")', "Invalid(" + value + ")");
  const bad = modify("42u64");
  const brokenLine = bad.slice(0, bad.indexOf("Invalid(42u64)")).split("\n").length;
  const firstText = "A stroke needs a request id.";
  const nextText = "A stroke needs a 16-byte request id.";
  const fixed = modify(JSON.stringify(firstText));
  const replacement = modify(JSON.stringify(nextText));

  report("configure");
  await configure(accounts, initial, previous, 1);
  const chat = await site(await context(), spec.conversation);
  const viewer = await inspect(chat, "conversation", "accounts");
  assert.equal(viewer.url, (await inspect(accounts, "accounts", "accounts")).url);
  assert.equal(viewer.sub, "viewer");
  assert.equal(viewer.project, project.project);
  assert.equal(viewer.surface, spec.surface);
  assert.equal((await inspect(chat, "conversation", "agent")).sub, "personal");
  await allowance(chat, "conversation", budget, 0, 1);
  await shown(chat, "1 of 1 call left");
  const send = turns(chat, agent, budget);
  report("budget");
  assert.equal(await send("read_head", {target: "main"}), refText(base));
  await activate(chat, "Check allowance");
  await shown(chat, "Allowance used");
  await fill(chat, "Message", prompt("open_change", {name: change, target: "main"}));
  await shown(chat, "This allowance is used up. Raise it in Accounts.");
  assert.ok(await button(chat, "Send · Propose changes").isDisabled());
  await allowance(accounts, "accounts", budget, 1, 1);
  assert.deepEqual(await read("initial"), {head: base, pending, changes});
  assert.deepEqual(errors, []);
  report("budget-refused");
  await accounts.reload();
  await configure(accounts, budget, 1, limit);
  await activate(chat, "Check allowance");
  await shown(chat, limit + " of " + limit + " calls left");

  const frozen = new Map();
  const state = async () => {
    const result = await read({change});
    assert.deepEqual(result.conflicts, []);
    assert.deepEqual(result.change.base, base);
    assert.equal(result.change.target, "main");
    assert.match(result.change.author, /^agent:[0-9a-f]{40}$/);
    for (const [i, row] of result.proposals.entries()) {
      const current = frozenProposal(row, result.points[i]);
      if (frozen.has(row.id)) assert.deepEqual(current, frozen.get(row.id));
      else frozen.set(row.id, current);
    }
    assert.equal(result.proposals.length, frozen.size);
    return result;
  };
  const write = async (expected, text) => {
    const result = await send("write_files", {change, expected: refText(expected),
      files: [{path: source, text, executable: false}], delete: []});
    const current = await state();
    assert.deepEqual(current.head, base);
    assert.equal(current.change.state, "open");
    const {tip} = current.change;
    assert.equal(result, "saved; the change tip is " + refText(tip));
    assert.equal(tip.generation, expected.generation + 1);
    assert.notEqual(tip.rev, expected.rev);
    verifyRevision(before, await read({rev: tip.rev}), text);
    return tip;
  };
  const analyze = async (tip, broken = false) => checkAnalysis(
    await send("workspace_query", {rev: tip.rev, workspace: "mosaic", operation: "diagnostics"}), broken, roots[0]);
  const propose = async (tip, count) => {
    const result = await send("propose", {change, expected: refText(tip)});
    const {head, change: row, proposals} = await state();
    assert.deepEqual(head, base);
    assert.equal(proposals.length, count);
    assert.equal(row.state, "proposed");
    assert.equal(result, "proposal " + row.proposal);
    const proposal = {id: row.proposal, change, target: "main", base, tip, proposer: row.author, state: "pending"};
    assert.deepEqual(proposals.filter(p => p.state === "pending"), [proposal]);
    const fragment = await linkHash(chat, spec, proposal);
    await activate(chat, "Plan and changes");
    await role(chat, "group", change).getByText("Proposed #" + proposal.id, {exact: true}).waitFor();
    await activate(chat, "Plan and changes");
    await role(inbox, "group", "Proposal #" + proposal.id).getByText("#" + proposal.id + " · " + proposal.proposer).waitFor();
    assert.equal(await linkHash(inbox, spec, proposal), fragment);
    return {proposal, fragment};
  };
  report("draft");
  assert.equal(await send("open_change", {name: change, target: "main"}), refText(base));
  const broken = await write(base, bad);
  const diagnostics = await analyze(broken, brokenLine);
  const kept = await state();
  assert.deepEqual(kept.head, base);
  assert.deepEqual(kept.change.tip, broken);
  assert.deepEqual(kept.proposals, []);
  verifyRevision(before, await read({rev: broken.rev}), bad);
  assert.deepEqual(errors, []);
  report("draft-retained");

  const openReview = async (proposal, text) => {
    const [page] = await Promise.all([projectContext.waitForEvent("page"), activate(inbox, "Review " + change + " in Surface", "link")]);
    await page.waitForLoadState("domcontentloaded");
    assert.equal(new URL(page.url()).origin, new URL(spec.surface).origin);
    await checkSurface(page, project, proposal, text, true);
    return page;
  };

  report("frozen-review");
  const first = await propose(await write(broken, fixed), 1);
  const check = await analyze(first.proposal.tip);
  assert.equal(check.compiler, diagnostics.compiler);
  assert.equal(check.target, diagnostics.target);
  assert.notEqual(check.snapshot, diagnostics.snapshot);
  const reviewPoint = async ({proposal}, analysis) => {
    const ref = {...frozen.get(proposal.id), tip: proposal.tip, analysis};
    await reviewFrozen(ref);
    const current = await state();
    assert.deepEqual(current.head, base);
    assert.deepEqual(current.proposals.filter(p => p.state === "pending"), [proposal]);
    return ref;
  };
  await reviewPoint(first, check);
  const reader = await site(await context(), spec.reader + first.fragment);
  await checkSurface(reader, project, first.proposal, firstText, false);
  const held = await freezeOwner(projectContext, project.url);
  const stale = await openReview(first.proposal, firstText);
  held.freeze();
  report("supersede");
  const second = await propose(await write(first.proposal.tip, replacement), 2);
  assert.notEqual(second.proposal.id, first.proposal.id);
  const prior = frozen.get(first.proposal.id);
  const selected = frozen.get(second.proposal.id);
  assert.notEqual(selected.edition, prior.edition);
  assert.notEqual(selected.root, prior.root);
  const superseded = {...first.proposal, state: "superseded"};
  assert.deepEqual((await state()).proposals.find(p => p.id === superseded.id), superseded);
  assert.deepEqual(await analyze(first.proposal.tip), check);
  verifyRevision(before, await read({rev: first.proposal.tip.rev}), fixed);
  await button(reader, "Modified " + source).waitFor({state: "detached"});
  assert.equal(await button(reader, "Land proposal…").count(), 0);
  await activate(stale, "Confirm landing");
  await shown(stale, "Waiting for Codebase…");
  held.release();
  await shown(stale, "Codebase refused the landing. Check the current target and proposal.");
  assert.equal(await button(stale, "Confirm landing").count(), 0);
  assert.equal(await button(stale, "Land proposal…").count(), 0);
  const refused = await state();
  assert.deepEqual(refused.head, base);
  assert.deepEqual(refused.proposals.find(p => p.id === second.proposal.id), second.proposal);
  report("source-stale-refused");

  const fresh = await analyze(second.proposal.tip);
  assert.equal(fresh.target, check.target);
  assert.equal(fresh.compiler, check.compiler);
  assert.notEqual(fresh.snapshot, check.snapshot);
  const accepted = await reviewPoint(second, fresh);
  const approved = await openReview(second.proposal, nextText);
  await activate(approved, "Confirm landing");
  await shown(approved, "Landed on main.");
  await caughtUp(inbox);
  await observe.reload();
  const landed = await state();
  assert.deepEqual(landed.head, {generation: base.generation + 1, rev: second.proposal.tip.rev});
  assert.equal(landed.change.state, "landed");
  assert.deepEqual(landed.proposals.sort((a, b) => a.id - b.id),
    [superseded, {...second.proposal, state: "landed"}]);
  verifyRevision(before, await read({rev: landed.head.rev, workspace: true}), replacement);
  verifyRevision(before, await read({rev: broken.rev}), bad);
  await allowance(accounts, "accounts", budget + 1n, limit, limit);
  await checkStorage(chat);
  await checkStorage(inbox);
  await checkStorage(approved);
  assert.deepEqual(errors, []);
  report("source-accepted");
  return {...accepted, head: landed.head};
}
