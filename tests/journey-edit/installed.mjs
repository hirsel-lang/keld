import assert from "node:assert/strict";
import {model, source} from "./evidence.mjs";

export async function inspect(page, app, service, query) {
  return page.evaluate(async ({app, service, query, source}) => {
    const {connections} = await import("/bindings/start.js");
    const {view} = await import("/bindings/view.js");
    const {connect, ref} = await import("/bindings/wire.js");
    const reply = await fetch("/session.json", {cache: "no-store", mode: "same-origin", redirect: "error",
      headers: {"X-Keld-App": app}, signal: AbortSignal.timeout(10000)});
    if (!reply.ok || view.app !== app) throw Error("missing installed session");
    const profile = connections(await reply.json(), view, location.origin);
    const {url, token, sub} = profile[service];
    if (!query) return {url, sub, project: profile.project, surface: profile.surfaceView};
    const bindings = (await view.load())[service];
    const open = credential => connect(bindings, bindings.module ?? (service === "codebase" ? "codebase" : "main"), url, credential);
    const wire = await open(token);
    let client;
    try {
      if (service === "accounts") return await wire.call("fixture_status", undefined);
      if (service === "agent") {
        const {agent, from} = query;
        const status = await wire.call("status", agent);
        if (from > status.next_pos || status.next_pos - from > 64n) throw Error("unexpected turn length");
        const entries = [];
        if (status.next_pos > from) {
          const log = await wire.call("transcript", {name: agent, from, limit: 64n});
          if (log.next_pos !== status.next_pos) throw Error("moving transcript");
          for (const [pos, entry] of log.entries) {
            if (pos !== from + BigInt(entries.length)) throw Error("incomplete transcript");
            entries.push(entry);
          }
          if (from + BigInt(entries.length) !== status.next_pos) throw Error("short transcript");
        }
        return {entries, status};
      }
      if (query === "refuse") {
        let stranger;
        try {
          stranger = await open("invalid");
        } catch (error) {
          if (error.code === "unavailable") return "refused";
          throw error;
        }
        await stranger.close();
        throw Error("invalid credential accepted");
      }
      const {Codebase} = await import("/bindings/codebase.js");
      client = new Codebase(wire, sub, profile.project);
      const head = ref(await wire.read("read_head", "main"));
      if (query.rev) {
        const entries = await client.revision(query.rev);
        const file = entries.find(e => e.path === source);
        const text = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(await client.file(file.file));
        let lock;
        if (query.workspace) {
          for (const e of entries) {
            if (e.path !== source && /^mosaic\/(hirsel\.(hdata|lock)|place\/.*\.(hirsel|hdata|hpkg))$/.test(e.path)) {
              const content = await client.file(e.file);
              if (e.path === "mosaic/hirsel.lock") lock = new TextDecoder("utf-8", {fatal:true}).decode(content);
              if (e.kind !== "file" || content.length !== e.size) throw Error("invalid Mosaic workspace");
            }
          }
        }
        return {head, entries, text, lock};
      }
      if (query.change) {
        const change = await client.change(query.change);
        await client.open();
        const proposals = (await client.proposals()).filter(p => p.change === query.change);
        const conflicts = (await client.conflicts()).filter(c => c.change === query.change);
        const points = await Promise.all(proposals.map(row => client.proposal(row.id)));
        return {head, change, proposals, conflicts, points};
      }
      await client.open();
      return {head, changes: (await client.changes()).map(c => c.name),
        pending: (await client.proposals()).filter(p => p.state === "pending")};
    } finally {
      await (client ?? wire).close();
    }
  }, {app, service, query, source});
}

export async function allowance(page, app, generation, used, limit) {
  const reading = await inspect(page, app, "accounts", "status");
  assert.equal(reading.model, model);
  const {status} = reading;
  assert.equal(status.offer.generation, generation);
  if (limit) {
    assert.equal(status.state.tag, "Enabled");
    assert.equal(status.offer.model, model);
  } else {
    assert.equal(status.state.tag, "Disconnected");
  }
  assert.equal(status.limit, BigInt(limit));
  assert.equal(status.used, BigInt(used));
  assert.equal(reading.exhausted, limit > 0 && used === limit);
}

export async function site(context, url) {
  const page = await context.newPage();
  const response = await page.goto(url);
  assert.ok(response?.ok());
  assert.equal(new URL(page.url()).origin, new URL(url).origin);
  return page;
}
