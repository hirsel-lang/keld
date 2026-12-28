import {catalog, unavailableReason} from "./catalog.js";

const NAMED = [
  ["inbox", /^inbox$/],
  ["surface", /^surface$/],
  ["conversation", /^(?:agent|agents|lash|conversation)$/],
  ["accounts", /^(?:account|accounts|identity|identities)$/],
  ["loops", /^(?:loop|loops)$/],
  ["mosaic", /^mosaic$/],
];

function words(text) {
  return String(text ?? "").normalize("NFKC").toLowerCase()
    .replace(/([a-z])([0-9])|([0-9])([a-z])/g, "$1$3 $2$4").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

// An operator icon wins. Otherwise the first named family with a matching word.
function kindOf(row) {
  if (typeof row.icon === "string" && NAMED.some(([kind]) => kind === row.icon)) return row.icon;
  const tokens = words(row.name);
  for (const [kind, pattern] of NAMED) if (tokens.some(token => pattern.test(token))) return kind;
  return row.type === "Services" ? "service" : row.type === "Installed" ? "app" : "link";
}

const string = value => typeof value === "string" ? value : "";

export function inventory(data, home) {
  const rows = data ? catalog(data, home) : [];
  const session = data?.session;
  const signedIn = string(session?.label) && string(session?.method);
  const accounts = rows.find(row => row.type === "Linked" && row.icon === "accounts" && row.view);
  return {
    available: !!data, online: !!data?.hub,
    label: signedIn ? session.label : "", principal: signedIn ? string(session.name) : "",
    method: signedIn ? session.method : "", accounts: signedIn ? string(accounts?.view) : "",
    rows: rows.map(row => ({
      id: row.id, name: row.name, category: row.type, icon: kindOf(row),
      access: string(row.access), description: string(row.description), url: string(row.view),
      address: row.view ? new URL(row.view).host : "", reason: row.view ? "" : unavailableReason(row),
      local: !!row.remoteLocal, revision: string(row.revision), accepted: string(row.acceptedSource),
      release: string(row.release), target: string(row.target), operation: string(row.operation),
      recovery: string(row.recovery), birth: string(row.birth), activation: string(row.activation),
      generation: string(row.generation),
      endpoint: string(row.endpoint), key: string(row.key),
      choices: (row.choices ?? []).map(({key, label, title, detail, href}) => ({key: string(key), label, title, detail, href})),
    })),
  };
}
