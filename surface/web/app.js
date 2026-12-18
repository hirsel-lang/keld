import {h} from "../../web/lib/dom.js";
import {decode, formatBytes} from "../../web/lib/text.js";
import {sameRef, short} from "../../web/lib/digest.js";
import {handoffName, matchesProposal, parseReview} from "../../web/lib/review.js";
import {
  changedBetween, changeSummary, confirmsLanding, conversationLink, landingReview, matchesReview,
} from "../../web/lib/comparison.js";

const action = (label, onClick, primary = false) =>
  h("button", {type: "button", class: primary ? "primary" : "", onClick}, label);
const link = (label, href) => h("a", {href, target: "_blank", rel: "noopener noreferrer"}, label);
const refLabel = ref => short(ref.rev) + " · g" + ref.generation;
const label = change => change.name + (change.proposal === null ? "" : " · #" + change.proposal);
const asMap = (rows, key) => new Map(rows.map(row => [row[key], row]));

function picker(name, empty, rows, value, choose) {
  const select = h("select", {"aria-label": name, onChange: () => choose(select.value)},
    h("option", {value: ""}, empty), rows.map(row => h("option", {value: row.name}, label(row))));
  select.value = value;
  return h("label", {}, name, select);
}

function side(client, title, entry, signal) {
  const body = h("section", {}, h("h3", {}, title));
  if (!entry) {
    body.append(h("p", {}, "Absent"));
    return body;
  }
  body.append(h("small", {title: entry.file},
    entry.kind + " · " + formatBytes(entry.size) + " · " + short(entry.file)));
  if (entry.size > 2 * 1024 * 1024) {
    body.append(h("p", {}, "Too large to display inline."));
    return body;
  }
  const content = h("p", {}, "Reading…");
  body.append(content);
  client.file(entry.file, {signal}).then(bytes => {
    if (signal.aborted) return;
    const doc = decode(bytes, {preserveEndings: true});
    if (doc.kind === "binary") {
      content.textContent = "Binary content";
      return;
    }
    const ending = !doc.text ? "Empty" : /[\n\r]$/.test(doc.text) ? "Final newline" : "No final newline";
    content.replaceWith(h("small", {}, "UTF-8" + (doc.bom ? " + BOM" : "") + " · " + doc.eol.toUpperCase() + " · " + ending),
      h("pre", {tabindex: "0"}, doc.text));
  }).catch(() => {
    if (!signal.aborted) {
      content.setAttribute("role", "alert");
      content.replaceChildren("Could not read verified content. ", action("Retry file", () => {
        if (!signal.aborted) body.replaceWith(side(client, title, entry, signal));
      }));
    }
  });
  return body;
}

function comparison(client, files, left, right, signal) {
  const names = {"+": "Added", "−": "Removed", M: "Modified"};
  const summary = files.length ? changeSummary(files) : "Identical contents";
  return h("div", {class: "comparison"},
    h("h2", {}, summary),
    files.map(file => {
      const row = h("details", {class: "file"},
        h("summary", {}, h("span", {class: "kind"}, names[file.status]), h("bdi", {}, file.path)));
      row.addEventListener("toggle", () => {
        if (!row.open || signal.aborted || row.childElementCount > 1) return;
        row.append(h("div", {class: "sides"},
          side(client, left, file.a, signal), side(client, right, file.b, signal)));
      });
      return row;
    }));
}

export function mount(root, client, {review = null, conversationView, home} = {}) {
  const project = h("span", {class: "project"});
  const controls = h("div", {class: "controls"});
  const status = h("p", {role: "status"}, "Reading saved changes…");
  const alert = h("p", {role: "alert"});
  const heading = h("div", {class: "heading"});
  const result = h("div", {});
  const actions = h("div", {class: "actions"});
  root.replaceChildren(h("header", {}, h("strong", {}, "Surface"), project, home && link("Home ↗", home)),
    controls, status, alert, heading, actions, result);
  const lifetime = new AbortController();
  const options = {signal: lifetime.signal};
  let connected = false, read = 0, owner = false, changes, proposals, targets;
  let selected, alternate, display, confirmation, pending, uncertain, lastLanded;
  let reviewedBy, readFailed = false;
  let ready = false;

  function clear() {
    display?.abort();
    display = selected = alternate = confirmation = null;
    reviewedBy = undefined;
    ready = false;
    heading.replaceChildren();
    result.replaceChildren();
    actions.replaceChildren();
  }

  function current(change) {
    const row = changes.get(change.name);
    return row && sameRef(row.tip, change.tip) && sameRef(row.base, change.base) &&
      row.target === change.target && row.proposal === change.proposal &&
      (row.proposal === null || matchesProposal(row, proposals.get(row.proposal)));
  }

  function canLand() {
    if (!owner || !connected || !ready || !selected || alternate || pending || uncertain || !current(selected)) return false;
    const proposal = proposals.get(selected.proposal);
    return proposal?.state === "pending" && proposal.id !== lastLanded && sameRef(targets.get(selected.target)?.head, selected.base);
  }

  function renderActions() {
    actions.replaceChildren();
    if (!selected || !ready || !connected) return;
    const proposal = proposals.get(selected.proposal);
    if (pending) {
      actions.textContent = "Waiting for Codebase…";
    } else if (proposal && (proposal.state === "landed" || proposal.id === lastLanded)) {
      if (!uncertain) status.textContent = "Landed on " + selected.target + ".";
    } else if (proposal && !sameRef(targets.get(selected.target)?.head, selected.base)) {
      actions.textContent = "Target moved or unavailable. Review a new proposal before landing.";
    } else if (canLand()) {
      if (confirmation && matchesReview(proposal, confirmation)) {
        const frozen = confirmation;
        const cancel = action("Cancel", () => { confirmation = null; renderActions(); });
        actions.append(h("section", {class: "confirm", "aria-label": "Confirm proposal"},
          h("strong", {}, "Land #" + proposal.id + " by " + proposal.proposer + " on " + proposal.target + "?"),
          h("p", {}, "Replace " + refLabel(proposal.base) + " with " + refLabel(proposal.tip) +
            ". No test results are attached. This updates Codebase only."),
          cancel, action("Confirm landing", () => land(frozen), true)));
        cancel.focus();
      } else {
        actions.append(action("Land proposal…", () => {
          if (!canLand() || proposals.get(selected.proposal) !== proposal) return;
          confirmation = landingReview(proposal, crypto.randomUUID());
          renderActions();
        }, true));
      }
    }
    if (conversationView && handoffName(selected.name) && !confirmation && !pending) {
      actions.append(link("Discuss ↗", conversationLink(conversationView, {change: selected.name, tip: selected.tip})));
    }
  }

  async function land(frozen) {
    if (confirmation !== frozen || !canLand() || !matchesReview(proposals.get(selected.proposal), frozen)) return;
    pending = frozen;
    confirmation = null;
    renderControls();
    renderActions();
    try {
      const head = await client.land(frozen.request, options);
      if (!confirmsLanding(head, frozen)) throw new Error();
      lastLanded = frozen.request.proposal;
      status.textContent = "Landed on " + frozen.request.target + ".";
    } catch (error) {
      if (["moved", "stale", "invalid", "forbidden", "missing"].includes(error?.code)) {
        alert.textContent = "Codebase refused the landing. Check the current target and proposal.";
        clear();
      } else {
        uncertain = frozen;
        status.textContent = "Landing #" + uncertain.request.proposal + " is unconfirmed. No request was resent.";
      }
    } finally {
      pending = null;
      if (!lifetime.signal.aborted) refresh();
    }
  }

  function renderControls() {
    const rows = [...changes.values()];
    controls.replaceChildren(picker("Change", rows.length ? "Choose a change" : "No saved changes",
      rows, selected?.name ?? "", name => show(changes.get(name))),
      selected && rows.length > 1 ? picker("Compare with", "Original version",
        rows.filter(row => row.name !== selected.name), alternate?.name ?? "",
        name => show(selected, changes.get(name))) : document.createTextNode(""),
      action("Refresh", () => refresh()));
    for (const input of controls.querySelectorAll("button, select")) input.disabled = !!pending;
  }

  async function show(change, other) {
    if (pending || !connected) return;
    clear();
    if (!uncertain) status.textContent = "";
    alert.textContent = "";
    if (!change || !current(change) || (other && !current(other))) {
      if (change) alert.textContent = "This selection changed. Choose a current revision.";
      renderControls();
      return;
    }
    selected = change;
    alternate = other;
    renderControls();
    const before = other?.tip ?? change.base;
    const left = (other?.name ?? "Original") + " · " + refLabel(before);
    const right = change.name + " · " + refLabel(change.tip);
    const proposal = proposals.get(change.proposal);
    reviewedBy = proposal?.proposer;
    heading.replaceChildren(
      h("h1", {}, change.name),
      h("p", {}, proposal ? "Proposal #" + proposal.id + " by " + proposal.proposer : "Saved by " + change.author,
        " · Target " + change.target),
      h("p", {class: "versions"}, left, " → ", right),
      h("small", {}, other ? "Comparing alternatives. Choose Original version to review a landing." :
        "Saved revisions only. No test results are attached."));
    display = new AbortController();
    const {signal} = display;
    result.textContent = "Verifying revisions…";
    try {
      const [a, b] = await Promise.all([client.revision(before.rev, {signal}), client.revision(change.tip.rev, {signal})]);
      if (signal.aborted) return;
      result.replaceChildren(comparison(client, changedBetween(a, b), left, right, signal));
      ready = true;
      renderActions();
    } catch {
      if (!signal.aborted) {
        result.replaceChildren(action("Try again", () => show(change, other)));
        alert.textContent = "Could not verify both saved revisions.";
      }
    }
  }

  async function refresh() {
    const id = ++read;
    connected = false;
    actions.replaceChildren();
    try {
      const [session, cs, ps, ts] = await Promise.all([
        client.session(options), client.changes(options), client.proposals(options), client.targets(options),
      ]);
      if (lifetime.signal.aborted || read !== id) return;
      connected = true;
      owner = session.principal === "owner" && session.operations.includes("codebase.land");
      project.textContent = session.project;
      changes = asMap(cs, "name");
      proposals = asMap(ps, "id");
      targets = asMap(ts, "name");
      if (uncertain) {
        const p = proposals.get(uncertain.request.proposal);
        if (p?.state === "landed" && matchesReview(p, uncertain) && matchesProposal(changes.get(p.change), p)) {
          lastLanded = p.id;
          status.textContent = "Landed on " + p.target + ".";
          uncertain = null;
        }
      }
      if (readFailed) {
        alert.textContent = "";
        readFailed = false;
      }
      if (selected && (!current(selected) || proposals.get(selected.proposal)?.proposer !== reviewedBy ||
          (alternate && !current(alternate)))) {
        clear();
        alert.textContent = "A selected revision changed. Choose a current revision.";
      }
      if (confirmation && (!canLand() || !matchesReview(proposals.get(selected.proposal), confirmation))) confirmation = null;
      if (review !== null) {
        const hint = parseReview(review);
        review = null;
        const row = hint && changes.get(hint.change);
        if (row && sameRef(row.tip, hint.tip) && row.proposal === hint.proposal && current(row)) {
          show(row);
          return;
        }
        alert.textContent = "This review is unavailable or out of date. Choose a current change.";
      }
      if (!selected && !pending && !uncertain && lastLanded === undefined) status.textContent = changes.size
        ? "Choose a change to compare saved revisions." : "Saved changes will appear here.";
      renderControls();
      renderActions();
    } catch {
      if (lifetime.signal.aborted || read !== id) return;
      clear();
      if (!uncertain) status.textContent = "";
      readFailed = true;
      alert.textContent = "Could not read the project.";
      controls.replaceChildren(action("Try again", refresh));
    }
  }

  const unsubscribe = client.subscribe(event => {
    if (event.type === "connection" && event.state !== "open") {
      read++;
      connected = false;
      clear();
      if (!uncertain) status.textContent = "";
      controls.replaceChildren();
      readFailed = true;
      alert.textContent = "Connection lost. Reopen Surface to reconnect.";
    } else if (!pending && ["connection", "target", "change", "proposal"].includes(event.type)) {
      refresh();
    }
  });
  return {unmount() { lifetime.abort(); unsubscribe(); clear(); root.replaceChildren(); }};
}
