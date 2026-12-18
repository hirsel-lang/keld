import {h, swap} from "../../web/lib/dom.js";
import {short, sameRef} from "../../web/lib/digest.js";
import {matchesProposal, reviewLink} from "../../web/lib/review.js";

function decision(proposal, change, target, surfaceView) {
  const valid = matchesProposal(change, proposal);
  const moved = valid && !sameRef(target?.head, proposal.base);
  const href = valid && reviewLink(surfaceView, {
    change: proposal.change,
    tip: {rev: proposal.tip.rev, generation: String(proposal.tip.generation)},
    proposal: proposal.id,
  });
  const action = href
    ? h("a", {href, rel: "noopener noreferrer", target: "_blank",
        dataset: {focusKey: String(proposal.id)}, "aria-label": "Review " + proposal.change + " in Surface"},
        moved ? "Inspect ↗" : "Review ↗")
    : h("span", {class: "note"}, valid ? "Surface link unavailable" : "Awaiting current revision");
  return h("li", {},
    h("div", {},
      h("span", {class: "meta"}, "#" + proposal.id + " · ", h("bdi", {}, proposal.proposer)),
      h("h2", {}, h("bdi", {}, proposal.change)),
      h("span", {class: "detail"}, "Into ", h("bdi", {}, proposal.target), " · ", short(proposal.tip.rev)),
      moved && h("p", {class: "warning"}, "Target moved. A new proposal is needed.")),
    action);
}

export function mount(root, client, {home, surfaceView} = {}) {
  const project = h("span", {class: "project"});
  const status = h("p", {role: "status"}, "Reading proposals…");
  const list = h("ol", {"aria-label": "Pending proposals"});
  const reload = h("button", {type: "button", onClick: () => location.reload()}, "Reconnect");
  const retry = h("button", {type: "button", onClick: refresh}, "Try again");
  const notice = h("div", {});
  const lifetime = new AbortController();
  const options = {signal: lifetime.signal};
  let version = 0;
  root.replaceChildren(
    h("header", {}, h("strong", {}, "Inbox"), project,
      home && h("a", {href: home, target: "_blank", rel: "noopener noreferrer"}, "Home ↗")),
    h("h1", {}, "Needs review"), status, notice, list);

  async function refresh() {
    const id = ++version;
    try {
      const [session, cs, ps, ts] = await Promise.all([
        client.session(options), client.changes(options), client.proposals(options), client.targets(options),
      ]);
      if (id !== version) return;
      const changes = new Map(cs.map(c => [c.name, c]));
      const targets = new Map(ts.map(t => [t.name, t]));
      const pending = ps.filter(p => p.state === "pending").sort((a, b) => a.id - b.id);
      project.textContent = session.project;
      notice.replaceChildren();
      swap(list, ...pending.map(p => decision(p, changes.get(p.change), targets.get(p.target), surfaceView)));
      status.textContent = pending.length === 0 ? "You’re caught up. New proposals will appear here."
        : pending.length === 1 ? "1 proposal" : pending.length + " proposals · oldest first";
    } catch {
      if (id !== version) return;
      list.replaceChildren();
      status.textContent = "Could not read the pending proposals.";
      notice.replaceChildren(retry);
    }
  }

  const unsubscribe = client.subscribe(event => {
    if (event.type === "connection" && event.state !== "open") {
      version++;
      list.replaceChildren();
      const closed = event.state === "closed";
      status.textContent = closed ? "Connection lost. Reopen Inbox to check for decisions." : "Reconnecting…";
      notice.replaceChildren(...(closed ? [reload] : []));
    } else if (event.type !== "conflict") {
      refresh();
    }
  });
  if (!version) refresh();
  return {unmount() {
    version++;
    lifetime.abort();
    unsubscribe();
    root.replaceChildren();
  }};
}
