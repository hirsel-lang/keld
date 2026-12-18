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

export function catalog(data, home) {
  const rows = [];
  if (!Array.isArray(data.links) || (data.hub !== null &&
      (!Array.isArray(data.hub.apps) || !Array.isArray(data.hub.services)))) throw new Error("Invalid catalog");
  if (data.hub !== null) {
    for (const app of data.hub.apps) {
      if (typeof app.activation !== "string" || !/^\d+$/.test(app.activation)) throw new Error("Invalid activation");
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
    const url = address(link.view, home);
    // Front reserves this path for a private form POST from the owner page.
    if (url.pathname === "/hirsel/handoff") throw new Error("Handoff is not a display link");
    if (local(url.hostname) && !local(home.hostname)) throw new Error("Local link on a remote home");
    rows.push({id: "link/" + url.href, name: link.name, type: "Linked", view: url.href,
      description: link.description, access: link.access, icon: link.icon});
  }
  if (new Set(rows.map(r => r.id)).size !== rows.length) throw new Error("Duplicate catalog item");
  return rows;
}

export function unavailableReason(item) {
  if (!item.birth) return "This service has not been provisioned.";
  if (item.remoteLocal) return "This address is local to the Hub machine.";
  if (item.type === "Installed") return "Opening this app requires owner approval. This catalog can only show its details.";
  return "This service has no browser view.";
}

export function matching(rows, category, query) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return rows.filter(r => (category === "All" || r.type === category) && terms.every(term =>
    [r.name, r.description, r.birth, r.key, r.view, r.endpoint, r.type].join(" ").toLowerCase().includes(term)));
}
