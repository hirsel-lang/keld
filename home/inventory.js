import {catalog, unavailableReason} from "./catalog.js";
import {kindOf} from "./canvas/model.js";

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
