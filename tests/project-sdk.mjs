import {sha, treeRev} from "../dev/web/test/fixture.js";

export const source = "export const searchable = true;\n";
function revision(files) {
  const rows = Object.entries(files).map(([path, text]) => ({path, text, file: sha(text), kind: "file"}));
  return {rev: treeRev(rows), rows};
}
const project = revision({"menu.js": source});
export const tip = project.rev;
const draftProject = revision({"hirsel.hdata": "menu manifest", "hirsel.lock": "menu pins", "menu.hirsel": "fn menu() {}\n"});

export const projectSDK = `
import {digest, encoder, hex, option} from "/bindings/wire.js";
const project = location.search === "?draft" ? ${JSON.stringify(draftProject)} : ${JSON.stringify(project)};
const blobs = new Map(project.rows.map(r => [r.file, encoder.encode(r.text)]));
const author = encoder.encode("agent:" + "1".repeat(40));
const base = {rev: digest("${treeRev([])}"), generation: 4n};
const tip = {rev: digest(project.rev), generation: 5n};
const ready = value => ({tag:"Ready", value});
const row = (key, value) => ({key, value:option(value)});
const table = rows => () => ({value:() => ready({tag:"Allowed"}), rows:() => ready(rows), unsubscribe() {}});
const read = f => arg => ({value:() => ready({tag:"Found", value:f(arg)}), unsubscribe() {}});
const entries = {
  heads:table([row("main", base)]),
  changes:table([row("menu-search", {author, target:"main", base, tip, state:{tag:"Proposed", value:12n}})]),
  proposals:table([row(12n, {change:"menu-search", target:"main", base, tip, proposer:author, state:{tag:"Pending"}})]),
  conflicts:table([]),
  read_tree:read(({rev}) => ({next:option(null), entries:hex(rev) === hex(base.rev) ? [] :
    project.rows.map(({path,file}) => ({path, kind:{tag:"Regular"}, file:digest(file), size:BigInt(blobs.get(file).length)}))})),
  read_file:read(file => ({size:BigInt(blobs.get(hex(file)).length)})),
  read_part:read(({file}) => blobs.get(hex(file))),
};
window.writes = [];
export function bind() {
  const writes = new Proxy({}, {get:(_, key) => () => window.writes.push(key)});
  return {call:{modules:{codebase:{entries:writes}}}, subscribeDecoded:{modules:{codebase:{entries}}}};
}`;
