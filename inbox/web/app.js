import {actions, browser, button, caption, card, heading, link, stack, text} from "../../essentials-ui/host.js";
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
  return card("Proposal #" + proposal.id,
    caption("#" + proposal.id + " · " + proposal.proposer),
    text(proposal.change, "Subheading"),
    text("Into " + proposal.target + " · " + short(proposal.tip.rev)),
    moved && text("Target moved. A new proposal is needed.", "Alert"),
    href ? link(moved ? "Inspect ↗" : "Review ↗", href, "Review " + proposal.change + " in Surface")
      : caption(valid ? "Surface link unavailable" : "Awaiting current revision"));
}

export function mount(root, client, {home, surfaceView, ui = browser(root, "Inbox")} = {}) {
  const lifetime = new AbortController();
  const options = {signal: lifetime.signal};
  let version = 0, project = "", offset = 0;
  let decisions = [];
  function draw(status, retry) {
    const page = 24;
    if (offset >= decisions.length) offset = Math.max(0, Math.floor((decisions.length - 1) / page) * page);
    const move = by => { offset += by; draw(status); };
    ui.draw({main:[
      actions(text("Inbox", "Subheading"), caption(project), link("Home ↗", home)),
      stack(heading("Needs review"), text(status, retry ? "Alert" : "Status"), retry),
      decisions.length > page && actions(button("Previous", () => move(-page), {disabled: !offset}),
        caption((offset + 1) + "–" + Math.min(offset + page, decisions.length)),
        button("Next", () => move(page), {disabled:offset + page >= decisions.length})),
      ...decisions.slice(offset, offset + page),
    ]});
  }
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
      project = session.project;
      decisions = pending.map(p => decision(p, changes.get(p.change), targets.get(p.target), surfaceView));
      draw(pending.length === 0 ? "You’re caught up. New proposals will appear here."
        : pending.length === 1 ? "1 proposal" : pending.length + " proposals · oldest first");
    } catch {
      if (id !== version) return;
      decisions = [];
      draw("Could not read the pending proposals.", button("Try again", refresh));
    }
  }

  draw("Reading proposals…");
  const unsubscribe = client.subscribe(event => {
    if (event.type === "connection" && event.state !== "open") {
      version++;
      decisions = [];
      const closed = event.state === "closed";
      draw(closed ? "Connection lost. Reopen Inbox to check for decisions." : "Reconnecting…",
        closed && button("Reconnect", () => location.reload()));
    } else if (event.type !== "conflict") {
      refresh();
    }
  });
  if (!version) refresh();
  return {unmount() {
    version++;
    lifetime.abort();
    unsubscribe();
    ui.close();
  }};
}
