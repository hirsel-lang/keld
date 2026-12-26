function appName(key) {
  if (typeof key !== "string" || !/^(?:[0-9a-f]{2})*$/.test(key)) throw new Error("Invalid application key");
  if (key === "") return "0x";
  try {
    const bytes = Uint8Array.from(key.match(/../g), pair => parseInt(pair, 16));
    const text = new TextDecoder("utf-8", {fatal: true}).decode(bytes);
    if (text.trim() && !/[\p{Cc}\p{Cf}]/u.test(text)) return text;
  } catch { /* An instance key can be arbitrary bytes. */ }
  return "0x" + key;
}

function local(host) {
  host = host.replace(/\.$/, "");
  return ["127.0.0.1", "localhost", "[::1]"].includes(host) || host.endsWith(".localhost");
}

function address(raw, home) {
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash || url.origin === home.origin ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && local(url.hostname)))) {
    throw new Error("Unexpected application address");
  }
  return url;
}

function instance(reach, home) {
  const birth = reach.place.text;
  const url = address(reach.base, home);
  if (typeof birth !== "string" || !/^[a-z0-9-]+$/.test(birth) || !url.hostname.startsWith(birth + ".") ||
      reach.base !== url.origin + "/hirsel") throw new Error("Address does not match the instance");
  const remoteLocal = local(url.hostname) && !local(home.hostname);
  // Reach identifies a Place Wire endpoint. It carries no browser publication.
  return {birth, endpoint: url.href, remoteLocal};
}

function displayLink(raw, home) {
  const url = address(raw, home);
  if (url.pathname === "/hirsel/handoff") throw new Error("Handoff is not a display link");
  if (local(url.hostname) && !local(home.hostname)) throw new Error("Local link on a remote home");
  return url.href;
}

const named = value => typeof value === "string" && value.trim() !== "";
const decimal = value => typeof value === "string" && /^\d+$/.test(value);

function recovery(upgrade, running) {
  if (!named(upgrade.operation) || !decimal(upgrade.generation) || !named(upgrade.expected) || !named(upgrade.template) ||
      !decimal(upgrade.activation)) throw new Error("Invalid saved upgrade");
  const pending = "Activation unconfirmed. Check the running release before making another change.";
  if (!running) return pending;
  if (running.birth !== upgrade.expected || running.generation !== upgrade.generation)
    return "The instance changed. Review the replacement.";
  if (BigInt(running.activation) <= BigInt(upgrade.activation)) return pending;
  return running.release === upgrade.template ? "The requested release is running." :
    "A different release is running. Review it before making another change.";
}

function destination(link, home) {
  const d = link.destination;
  if (!named(d.id) || !["reference", "copy"].includes(d.kind)) throw new Error("Invalid destination");
  const remote = d.kind === "reference";
  const row = {
    id: d.kind + "/" + d.id, type: "Linked", icon: link.icon, description: link.description,
    name: link.name + (remote ? " · My view" : " · My Home"),
    access: remote ? "Saved reference" : "Independent copy", view: null,
  };
  if (d.state !== "available") {
    row.access += d.state === "revoked" ? " · Access revoked" : " · Unavailable";
    row.reason = d.state === "revoked" ? "Access ended. Independent copies are unchanged." :
      "This destination is unavailable. Refresh to check again.";
    return row;
  }
  row.view = displayLink(link.view, home);
  if (link.access) row.access += " · " + link.access;
  const {running, owner, upgrade} = d;
  if (running) {
    if (!named(running.birth) || !decimal(running.generation) || !decimal(running.activation) || !named(running.release))
      throw new Error("Invalid running release");
    row.generation = running.generation;
    row.birth = running.birth;
    row.activation = running.activation;
    row.release = running.release;
  }
  if (named(d.revision)) row.revision = d.revision;
  if (named(d.acceptedSource)) row.acceptedSource = d.acceptedSource;
  if (upgrade) {
    row.recovery = recovery(upgrade, running);
    row.operation = upgrade.operation;
    row.target = upgrade.template;
  }
  const choices = row.choices = [];
  if (d.editView) choices.push({label: "Change my view", title: "Changing my view",
    detail: "Only my presentation changes. The app and its data stay where they are.", href: displayLink(d.editView, home)});
  if (!upgrade && running && owner?.canActivate === true && owner.generation === running.generation && owner.birth === running.birth &&
      owner.activation === running.activation && owner.review) {
    choices.push({label: "Change for everyone", title: "Changing " + link.name + " for everyone",
      detail: "Review the release in the owner client. A proposal still needs approval.", href: displayLink(owner.review, home)});
  }
  if (d.fresh) choices.push({label: "Start my own", title: "Start fresh in My Home",
    detail: "Install a separate app with blank data.", href: displayLink(d.fresh, home)});
  const offer = d.export;
  if (named(offer?.key) && named(offer.content) && offer.view) {
    choices.push({key: offer.key, label: "Copy " + offer.content, title: "Copy " + offer.content + " to My Home",
      detail: "Import only the offered content. History and future changes stay with the original.",
      href: displayLink(offer.view, home)});
  }
  return row;
}

export function catalog(data, home) {
  const rows = [];
  if (!Array.isArray(data.links) || (data.hub !== null &&
      (!Array.isArray(data.hub.apps) || !Array.isArray(data.hub.services)))) throw new Error("Invalid catalog");
  if (data.hub !== null) {
    for (const app of data.hub.apps) {
      if (!decimal(app.activation)) throw new Error("Invalid activation");
      rows.push({id: "app/" + app.key, type: "Installed", name: appName(app.key), key: app.key,
        activation: app.activation, ...instance(app.reach, home), view: null});
    }
    for (const service of data.hub.services) {
      if (typeof service.name !== "string" || !service.name) throw new Error("Invalid service");
      if (service.reach?.tag !== "Some" && service.reach?.tag !== "None") throw new Error("Invalid service reach");
      const details = service.reach.tag === "None" ? {} : instance(service.reach.value, home);
      rows.push({id: "service/" + service.name, name: service.name, type: "Services", ...details, view: null});
    }
  }
  for (const link of data.links) {
    if (typeof link.name !== "string" || !link.name) throw new Error("Invalid link");
    if (link.destination !== undefined) {
      rows.push(destination(link, home));
      continue;
    }
    const view = displayLink(link.view, home);
    rows.push({id: "link/" + view, name: link.name, type: "Linked", view,
      description: link.description, access: link.access, icon: link.icon});
  }
  if (new Set(rows.map(r => r.id)).size !== rows.length) throw new Error("Duplicate catalog item");
  return rows;
}

export function unavailableReason(item) {
  if (item.reason) return item.reason;
  if (!item.birth) return "This service has not been provisioned.";
  if (item.remoteLocal) return "This address is local to the Hub machine.";
  if (item.type === "Installed") return "Opening this app requires owner approval. This catalog can only show its details.";
  return "This service has no browser view.";
}

export function matching(rows, category, query) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return rows.filter(r => (category === "All" || r.type === category) && terms.every(term =>
    [r.name, r.access, r.description, r.birth, r.key, r.view, r.endpoint, r.type].join(" ").toLowerCase().includes(term)));
}
