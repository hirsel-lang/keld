import {actions, browser, button, caption, card, group, heading, link, stack, text} from "../../essentials-ui/host.js";
import {decode, formatBytes} from "../../web/lib/text.js";
import {sameRef, short} from "../../web/lib/digest.js";
import {handoffName, matchesProposal, parseReview} from "../../web/lib/review.js";
import {
  changedBetween, changeSummary, confirmsLanding, conversationLink, landingReview, matchesReview,
} from "../../web/lib/comparison.js";

const refLabel = ref => short(ref.rev) + " · g" + ref.generation;
const label = change => change.name + (change.proposal === null ? "" : " · #" + change.proposal);
const asMap = (rows, key) => new Map(rows.map(row => [row[key], row]));
const kinds = {"+": "Added", "−": "Removed", M: "Modified"};
const PAGE = 4096;

async function content(client, entry, signal) {
  if (!entry) return {description:"Absent"};
  const meta = entry.kind + " · " + formatBytes(entry.size) + " · " + short(entry.file);
  if (entry.size > 2 * 1024 * 1024) return {description:meta + " · Too large to display inline."};
  try {
    const doc = decode(await client.file(entry.file, {signal}), {preserveEndings:true});
    if (doc.kind === "binary") return {description:meta + " · Binary content"};
    const ending = !doc.text ? "Empty" : /[\n\r]$/.test(doc.text) ? "Final newline" : "No final newline";
    return {description:meta + "\nUTF-8" + (doc.bom ? " + BOM" : "") + " · " + doc.eol.toUpperCase() + " · " + ending,
      source:doc.text};
  } catch {
    return {description:"Could not read verified content.", error:true};
  }
}

export function mount(root, client, {review = null, conversationView, home, ui = browser(root, "Surface")} = {}) {
  const lifetime = new AbortController();
  const options = {signal:lifetime.signal};
  let connected = false, read = 0, owner = false, changes, proposals, targets;
  let selected, alternate, display, confirmation, pending, uncertain, lastLanded;
  let reviewedBy, readFailed = false;
  let ready = false, project = "", status = "Reading saved changes…", alert = "";
  let files = [], expanded = new Map(), verifyFailed = false, picker, focus;
  let first = 0;

  function clear() {
    display?.abort();
    display = selected = alternate = confirmation = picker = null;
    reviewedBy = undefined;
    ready = verifyFailed = false;
    files = [];
    first = 0;
    expanded.clear();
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

  function reviewActions(proposal) {
    if (!ready || !connected) return [];
    const items = [];
    if (pending) {
      items.push(text("Waiting for Codebase…", "Status"));
    } else if (proposal && (proposal.state === "landed" || proposal.id === lastLanded)) {
      if (!uncertain) status = "Landed on " + selected.target + ".";
    } else if (proposal && !sameRef(targets.get(selected.target)?.head, selected.base)) {
      items.push(text("Target moved or unavailable. Review a new proposal before landing.", "Alert"));
    } else if (canLand()) {
      if (confirmation && matchesReview(proposal, confirmation)) {
        const frozen = confirmation;
        return [card("Confirm proposal",
          text("Land #" + proposal.id + " by " + proposal.proposer + " on " + proposal.target + "?", "Subheading"),
          text("Replace " + refLabel(proposal.base) + " with " + refLabel(proposal.tip) +
            ". No test results are attached. This updates Codebase only."),
          button("Cancel", cancel), button("Confirm landing", () => land(frozen), {kind:"Primary", id:frozen.request.requestId}))];
      }
      items.push(button("Land proposal…", () => {
        if (!canLand() || proposals.get(selected.proposal) !== proposal) return;
        confirmation = landingReview(proposal, crypto.randomUUID());
        focus = "Cancel";
        draw();
      }, {kind:"Primary", id:"land:" + proposal.id}));
    }
    if (conversationView && handoffName(selected.name) && !pending) {
      items.push(link("Discuss ↗", conversationLink(conversationView, {change:selected.name, tip:selected.tip})));
    }
    return [actions(items)];
  }

  function cancel() {
    confirmation = null;
    picker = null;
    focus = "Land proposal…";
    draw();
  }

  async function land(frozen) {
    if (confirmation !== frozen || !canLand() || !matchesReview(proposals.get(selected.proposal), frozen)) return;
    pending = frozen;
    confirmation = null;
    draw();
    try {
      const head = await client.land(frozen.request, options);
      if (!confirmsLanding(head, frozen)) throw new Error();
      lastLanded = frozen.request.proposal;
      status = "Landed on " + frozen.request.target + ".";
    } catch (error) {
      if (["moved", "stale", "invalid", "forbidden", "missing"].includes(error?.code)) {
        alert = "Codebase refused the landing. Check the current target and proposal.";
        clear();
      } else {
        uncertain = frozen;
        status = "Landing #" + uncertain.request.proposal + " is unconfirmed. No request was resent.";
      }
    } finally {
      pending = null;
      if (!lifetime.signal.aborted) refresh();
    }
  }

  async function expand(file, retry = false) {
    if (!display || !files.includes(file)) return;
    if (!retry && expanded.has(file)) {
      expanded.delete(file);
      draw();
      return;
    }
    const {signal} = display;
    const record = {page:0};
    expanded.set(file, record);
    draw();
    const sides = await Promise.all([file.a, file.b].map(entry => content(client, entry, signal)));
    if (signal.aborted || expanded.get(file) !== record) return;
    record.sides = sides;
    draw();
  }

  function fileBlocks(file, left, right) {
    const record = expanded.get(file);
    const name = kinds[file.status] + " " + file.path;
    const result = [stack(button(name, () => expand(file), {kind:"Disclosure", active:!!record}))];
    if (!record) return result;
    if (!record.sides) return [...result, stack(caption("Reading…"))];
    const start = record.page * PAGE;
    const pages = Math.ceil(Math.max(...record.sides.map(s => s.source?.length ?? 0)) / PAGE);
    const show = by => { record.page += by; draw(); };
    const sides = record.sides.map((s, i) => {
      const raw = s.source ?? "";
      const boundary = n => /[\uDC00-\uDFFF]/.test(raw[n] ?? "") ? n - 1 : n;
      return text([i ? right : left, s.description, raw.slice(boundary(start), boundary(start + PAGE))].join("\n"), "Code");
    });
    result.push(group("Diff", file.path, sides));
    if (pages > 1) result.push(actions(button("Previous excerpt", () => show(-1), {disabled:record.page === 0}),
      caption("Excerpt " + (record.page + 1) + " of " + pages), button("Next excerpt", () => show(1), {disabled:record.page + 1 >= pages})));
    if (record.sides.some(s => s.error)) result.push(actions(button("Retry file", () => expand(file, true))));
    return result;
  }

  function compare() {
    if (!selected) return [];
    const change = selected, other = alternate;
    const proposal = proposals.get(change.proposal);
    const left = (other?.name ?? "Original") + " · " + refLabel(other?.tip ?? change.base);
    const right = change.name + " · " + refLabel(change.tip);
    const step = by => { first += by; draw(); };
    return [
      card("Saved revisions", heading(change.name),
        text((proposal ? "Proposal #" + proposal.id + " by " + proposal.proposer : "Saved by " + change.author)
          + " · Target " + change.target),
        text(left + " → " + right),
        caption(other ? "Comparing alternatives. Choose Original version to review a landing." :
          "Saved revisions only. No test results are attached. Accepting source does not activate a release.")),
      ...reviewActions(proposal),
      verifyFailed ? actions(button("Try again", () => show(change, other))) : !ready
        ? stack(caption("Verifying revisions…"))
        : stack(text(files.length ? changeSummary(files) : "Identical contents", "Subheading")),
      files.length > 16 && actions(button("Previous files", () => step(-16), {disabled:!first}),
        caption((first + 1) + "–" + Math.min(first + 16, files.length) + " of " + files.length),
        button("Next files", () => step(16), {disabled:first + 16 >= files.length})),
      ...files.slice(first, first + 16).flatMap(f => fileBlocks(f, left, right)),
    ];
  }

  function draw() {
    if (lifetime.signal.aborted) return;
    const menu = (name, value) => button(name + " · " + value, () => {
      confirmation = null;
      picker = picker === name ? null : name;
      draw();
    }, {kind:"Disclosure", name, active:picker === name, disabled:!!pending || !connected});
    const rows = [...(changes?.values() ?? [])];
    const choosing = picker === "Change";
    const body = compare();
    ui.draw({focus, escape:cancel, main:[
      actions(text("Surface", "Subheading"), caption(project), link("Home ↗", home)),
      readFailed ? actions(button("Try again", refresh)) : changes && actions(
        menu("Change", selected?.name ?? (rows.length ? "Choose a change" : "No saved changes")),
        selected && rows.length > 1 && menu("Compare with", alternate?.name ?? "Original version"),
        button("Refresh", refresh, {disabled:!!pending})),
      picker && connected && card(picker,
        button(choosing ? "Choose a change" : "Original version", () => show(choosing ? undefined : selected)),
        ...rows.filter(r => choosing || r.name !== selected.name).map(r =>
          button(label(r), () => choosing ? show(r) : show(selected, r), {name:r.name}))),
      stack(text(status, "Status"), text(alert, "Alert")),
      ...body,
    ]});
    focus = undefined;
  }

  async function show(change, other) {
    if (pending || !connected) return;
    clear();
    if (!uncertain) status = "";
    alert = "";
    if (!change || !current(change) || (other && !current(other))) {
      if (change) alert = "This selection changed. Choose a current revision.";
      draw();
      return;
    }
    selected = change;
    alternate = other;
    reviewedBy = proposals.get(change.proposal)?.proposer;
    display = new AbortController();
    const {signal} = display;
    draw();
    try {
      const [a, b] = await Promise.all([client.revision((other?.tip ?? change.base).rev, {signal}), client.revision(change.tip.rev, {signal})]);
      if (signal.aborted) return;
      files = changedBetween(a, b);
      ready = true;
    } catch {
      if (signal.aborted) return;
      verifyFailed = true;
      alert = "Could not verify both saved revisions.";
    }
    draw();
  }

  async function refresh() {
    const id = ++read;
    connected = false;
    draw();
    try {
      const [session, cs, ps, ts] = await Promise.all([
        client.session(options), client.changes(options), client.proposals(options), client.targets(options),
      ]);
      if (lifetime.signal.aborted || read !== id) return;
      connected = true;
      owner = session.principal === "owner" && session.operations.includes("codebase.land");
      project = session.project;
      changes = asMap(cs, "name");
      proposals = asMap(ps, "id");
      targets = asMap(ts, "name");
      if (uncertain) {
        const p = proposals.get(uncertain.request.proposal);
        if (p?.state === "landed" && matchesReview(p, uncertain) && matchesProposal(changes.get(p.change), p)) {
          lastLanded = p.id;
          status = "Landed on " + p.target + ".";
          uncertain = null;
        }
      }
      if (readFailed) {
        alert = "";
        readFailed = false;
      }
      if (selected && (!current(selected) || proposals.get(selected.proposal)?.proposer !== reviewedBy ||
          (alternate && !current(alternate)))) {
        clear();
        alert = "A selected revision changed. Choose a current revision.";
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
        alert = "This review is unavailable or out of date. Choose a current change.";
      }
      if (!selected && !pending && !uncertain && lastLanded === undefined) status = changes.size
        ? "Choose a change to compare saved revisions." : "Saved changes will appear here.";
      draw();
    } catch {
      if (lifetime.signal.aborted || read !== id) return;
      clear();
      if (!uncertain) status = "";
      readFailed = true;
      alert = "Could not read the project.";
      draw();
    }
  }

  const unsubscribe = client.subscribe(event => {
    if (event.type === "connection" && event.state !== "open") {
      read++;
      connected = false;
      clear();
      if (!uncertain) status = "";

      readFailed = true;
      alert = "Connection lost. Reopen Surface to reconnect.";
      draw();
    } else if (!pending && ["connection", "target", "change", "proposal"].includes(event.type)) {
      refresh();
    }
  });
  return {unmount() { lifetime.abort(); unsubscribe(); clear(); ui.close(); }};
}
