import {checkAbort, count, decoder, digest, encoder, optional, principal, problem, word} from "./wire.js";

// The lock inventories members and published roots. Only the compiler reads
// declarations, checks authority, resolves dependencies and answers queries.
function inventory(bytes) {
  const lock = decoder.decode(bytes);
  const rows = [...lock.matchAll(/^        \("([^"\n]+)", LockRow\(\n([\s\S]*?)^        \)\),$/gm)];
  if (!rows.length || rows.length !== lock.split("LockRow(").length - 1) {
    throw problem("invalid", "A complete generated hirsel.lock is required.");
  }
  const graph = new Map(), members = new Map();
  for (const [, id, body] of rows) {
    const kind = body.match(/\bkind: (Member|Published|Toolchain)\b/)?.[1];
    const deps = body.match(/^            edges: (\[[\s\S]*?\]),$/m)?.[1];
    if (!kind || !deps || graph.has(id)) throw problem("invalid", "Invalid lock row for " + id);
    graph.set(id, {kind, edges: JSON.parse(deps.replace(/,\s*\]$/, "]")), body});
    if (kind === "Member") {
      const dir = body.match(/\bdir: "([^"\\]+)"/)?.[1];
      if (!dir || members.has(dir) || (dir !== "." && dir.split("/").some(p => ["", ".", ".."].includes(p)))) {
        throw problem("invalid", "Invalid workspace member " + id);
      }
      members.set(dir, id);
    }
  }
  if (!members.size) throw problem("invalid", "The lock has no workspace members.");
  const queue = [...members.values()], seen = new Set(), pins = new Map();
  while (queue.length) {
    const id = queue.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const spec = graph.get(id);
    if (!spec) throw problem("invalid", "Missing lock row for " + id);
    if (spec.kind === "Toolchain") continue;
    queue.push(...spec.edges);
    if (spec.kind === "Published") {
      const digest = spec.body.match(/\broot: "sha256:([a-f0-9]{64})"/)?.[1];
      if (!digest) throw problem("invalid", "Missing root for " + id);
      if (pins.has(digest)) throw problem("invalid", "Duplicate library root for " + id);
      pins.set(digest, id);
    }
  }
  const dirs = [...members.keys()].sort(), roots = [...pins.keys()].sort();
  const names = new Map([["ws", members.get(".")]]);
  for (const dir of dirs) if (dir !== ".") names.set("ws/" + dir, members.get(dir));
  for (const root of roots) names.set("@" + root, pins.get(root));
  return {dirs, roots, names};
}

export function layout(bytes) {
  const {dirs, roots} = inventory(bytes);
  return {dirs, roots};
}

// Bind each inventory to the immutable lock file in the saved revision.
// The agent can query its own later edits while that lock still matches.
export async function compilerAttachment(client, service, rev, options) {
  if (principal(service.token, "compiler") !== "agent:dev") {
    throw problem("forbidden", "Compiler access must belong to the development agent.");
  }
  const workspaces = [];
  for (const entry of await client.revision(rev, options)) {
    if (entry.kind === "symlink" || !/(^|\/)hirsel\.lock$/.test(entry.path)) continue;
    checkAbort(options);
    const contents = await client.file(entry.file, options);
    let inventory;
    try { inventory = layout(contents); }
    catch {
      // A damaged lock remains readable and editable with the Codebase tools.
      continue;
    }
    const directory = entry.path === "hirsel.lock" ? "." : entry.path.slice(0, -"/hirsel.lock".length);
    workspaces.push({directory, lock: digest(entry.file), ...inventory});
  }
  return {url: service.url, token: encoder.encode(service.token), workspaces};
}

// Span columns count Unicode scalars, starting at one. Keep original bytes,
// including a leading BOM and the CR of a CRLF line ending.
export function offset(source, line, column) {
  const row = count(line), cell = count(column);
  if (!row || !cell) throw problem("invalid", "Invalid compiler position.");
  let at = 0;
  for (let i = 1; i < row; i++) {
    const next = source.indexOf(10, at);
    if (next === -1) throw problem("invalid", "Compiler line outside the file.");
    at = next + 1;
  }
  for (let i = 1; i < cell; i++) {
    if (at >= source.length || source[at] === 10) throw problem("invalid", "Compiler column outside the file.");
    do { at++; } while (at < source.length && (source[at] & 192) === 128);
  }
  return at;
}

function location(files, span, directory) {
  const key = span.file === "hirsel.hcfg" ? directory + "/" + span.file : span.file;
  const found = files.get(key);
  if (!found) return null;
  const {path, content} = found;
  decoder.decode(content);
  const start = offset(content, span.line, span.column);
  const end = offset(content, span.end_line, span.end_column);
  if (end < start) throw problem("invalid", "Invalid compiler range.");
  return {path, start, end};
}

function diagnostic(files, member, d) {
  const at = span => location(files, span, member.directory);
  const primary = at(d.at) ?? {path: d.at.file, start: 0, end: 0, external: true};
  const notes = d.related.map(note => ({...at(note.at), message: note.role}));
  for (const name of ["declared", "required"]) {
    if (d[name] && optional(d[name])) notes.push({message: name + " " + optional(d[name])});
  }
  const fixes = [];
  for (const fix of d.fixes) {
    if (fix.applicability.tag !== "Safe" || !fix.edits.length) continue;
    const edits = fix.edits.map(edit => {
      const range = at(edit.at);
      return range && {...range, replacement: edit.text};
    });
    if (edits.every(Boolean)) fixes.push({title: "Apply " + d.rule, edits});
  }
  return {severity: "error", code: d.rule, message: d.message, package: member.identity,
          ...primary, notes, fixes};
}

async function input(client, entry, options) {
  if (entry.kind === "symlink") throw problem("invalid", "A compiler input is a symbolic link.");
  checkAbort(options);
  return client.file(entry.file, options);
}

async function workspace(client, compiler, entries, base, scope, options, question) {
  const {dirs, roots, names} = scope;
  const parts = new Map(dirs.map(dir => [dir, []]));
  const files = new Map();
  if (!parts.has(".")) parts.set(".", []);
  const prefixes = dirs.filter(d => d !== ".").sort((a, b) => b.length - a.length);
  const directory = d => d === "." ? "ws" : "ws/" + d;
  let size = 0;
  for (const entry of entries) {
    if (!entry.path.startsWith(base)) continue;
    const name = entry.path.slice(base.length);
    if (!name.endsWith(".hirsel") && !/(^|\/)hirsel\.hcfg$/.test(name)) continue;
    const owner = prefixes.find(d => name.startsWith(d + "/")) ?? ".";
    if (owner === "." && !dirs.includes(".") && name !== "hirsel.hcfg") continue;
    const path = owner === "." ? name : name.slice(owner.length + 1);
    const content = await input(client, entry, options);
    size += content.byteLength + encoder.encode(name).length + 16;
    if (size > 245760) throw problem("too_large", "Workspace sources exceed the browser call limit. Run tools/analysis.py.");
    parts.get(owner).push({path, content});
    files.set(directory(owner) + "/" + path, {path: entry.path, content});
  }
  const members = [...parts.keys()].sort().map(d => ({directory: directory(d), files: parts.get(d)}));
  const query = question ? namedQuery(question, files, base) : {tag: "Diagnostics"};
  checkAbort(options);
  const reply = await compiler.call("analyze", {
    members, roots, include_tests: true, changes: [], queries: [query], max_rows: 2000n,
  }, options);
  checkAbort(options);
  const [answer] = reply;
  if (reply.length !== 1 || !answer?.revision || !answer.compiler_id || !answer.include_tests) {
    throw problem("invalid", "Incomplete workspace reply.");
  }
  const report = {members: [], diagnostics: [], truncated: false};
  const missing = new Set(names.keys());
  for (const member of answer.members) {
    if (!missing.delete(member.directory)) throw problem("invalid", "Unexpected or duplicate compiler coverage row.");
    const coverage = {Complete: "complete", Partial: "partial", UnavailableMember: "unavailable"}[member.coverage.tag];
    if (!coverage) throw problem("invalid", "Unknown compiler coverage.");
    report.members.push({package: member.identity || (base || ".") + " (workspace)", coverage,
                         reason: member.coverage.value});
    if (count(member.dropped)) report.truncated = true;
    for (const row of member.diagnostics) report.diagnostics.push(diagnostic(files, member, row));
  }
  for (const dir of missing) {
    report.members.push({package: base + dir, coverage: "unavailable", reason: "Missing compiler coverage."});
  }
  if (question) {
    const resolution = answer.resolution?.tag;
    if (!["Resolved", "Unresolved", "Ambiguous"].includes(resolution) || !Array.isArray(answer.sites)) {
      throw problem("invalid", "Incomplete symbol answer.");
    }
    const sites = answer.sites.map(row => {
      const file = files.get(row.path);
      const start = count(row.start), end = count(row.end);
      if (end < start || (file && (end > file.content.length
          || (file.content[start] & 192) === 128 || (file.content[end] & 192) === 128))) {
        throw problem("invalid", "The compiler range falls outside the saved text.");
      }
      return {path: file?.path ?? row.path, external: !file, start, end, definition: row.definition};
    });
    const authority = optional(answer.authority, a => ({...a, unresolved: optional(a.unresolved)}));
    return {...report, workspace: base.slice(0, -1) || ".", snapshot: answer.revision,
            definition: optional(answer.definition), resolution, sites, authority};
  }
  return report;
}

function namedQuery(q, files, base) {
  const path = "ws/" + q.path.slice(base.length);
  const subject = files.get(path);
  if (!subject) throw problem("invalid", "Choose a source file in a declared workspace member.");
  if (q.kind === "Definition") {
    const offset = word(q.offset);
    if (q.offset > subject.content.length || (subject.content[q.offset] & 192) === 128) {
      throw problem("invalid", "Choose a character in the saved file.");
    }
    return {tag: q.kind, values: [path, offset]};
  }
  const name = q.symbol?.trim();
  if (!name) throw problem("invalid", "Select a name in the editor or type a symbol.");
  if (q.kind === "Dependents") return {tag: q.kind, values: [name, Boolean(q.transitive)]};
  if (q.kind === "Authority" || q.kind === "References") return {tag: q.kind, value: name};
  throw problem("invalid", "Unknown compiler query.");
}

export async function queryRevision(client, compiler, rev, question, options) {
  if (!compiler) throw problem("forbidden", "No compiler is attached.");
  const tree = await client.revision(rev, options);
  const locks = tree.filter(e => /(^|\/)hirsel\.lock$/.test(e.path))
    .map(lock => ({lock, base: lock.path.slice(0, -"hirsel.lock".length)}))
    .filter(({base}) => question.path.startsWith(base)).sort((a, b) => b.base.length - a.base.length);
  if (!locks.length) throw problem("missing", "There is no frozen workspace for this file.");
  const {base, lock} = locks[0];
  const scope = inventory(await input(client, lock, options));
  return {rev, ...await workspace(client, compiler, tree, base, scope, options, question)};
}

export async function checkRevision(client, compiler, rev, options) {
  if (!compiler) throw problem("forbidden", "No compiler is attached.");
  const tree = await client.revision(rev, options);
  const locks = tree.filter(e => /(^|\/)hirsel\.lock$/.test(e.path));
  if (!locks.length) throw problem("missing", "This revision contains no frozen Hirsel workspace.");
  const result = {rev, members: [], diagnostics: [], truncated: false};
  for (const [index, lock] of locks.entries()) {
    checkAbort(options);
    const base = lock.path.slice(0, -"hirsel.lock".length);
    const label = base.slice(0, -1) || ".";
    options?.progress?.({index: index + 1, total: locks.length, workspace: label});
    let scope;
    try {
      scope = inventory(await input(client, lock, options));
      const report = await workspace(client, compiler, tree, base, scope, options);
      result.members.push(...report.members.map(row => ({...row, workspace: label})));
      result.diagnostics.push(...report.diagnostics);
      result.truncated ||= report.truncated;
    } catch (error) {
      checkAbort(options);
      if (error.code === "cancelled") throw error;
      const names = scope ? scope.names.values() : [base || "."];
      for (const name of names) {
        result.members.push({workspace: label, package: name || (base || ".") + " (workspace)",
                             coverage: "unavailable", reason: error.message});
      }
    }
  }
  return result;
}
