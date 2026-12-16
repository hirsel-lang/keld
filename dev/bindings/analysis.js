import {checkAbort, count, decoder, digest, encoder, optional, principal, problem} from "./wire.js";

// The lock inventories members and published roots. Only the compiler reads
// declarations, checks authority, resolves dependencies and answers queries.
export function layout(bytes) {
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
  const queue = [...members.values()], seen = new Set(), roots = new Set();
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
      roots.add(digest);
    }
  }
  return {dirs: [...members.keys()].sort(), roots: [...roots].sort()};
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

async function workspace(client, compiler, entries, base, lock, options) {
  const read = async entry => {
    if (entry.kind === "symlink") throw problem("invalid", "A compiler input is a symbolic link.");
    return client.file(entry.file, options);
  };
  const {dirs, roots} = layout(await read(lock));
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
    const content = await read(entry);
    size += content.byteLength + encoder.encode(name).length + 16;
    if (size > 245760) throw problem("too_large", "Workspace sources exceed the browser call limit. Run tools/analysis.py.");
    parts.get(owner).push({path, content});
    files.set(directory(owner) + "/" + path, {path: entry.path, content});
  }
  const members = [...parts.keys()].sort().map(d => ({directory: directory(d), files: parts.get(d)}));
  const reply = await compiler.call("analyze", {
    members, roots, include_tests: true, changes: [], queries: [{tag: "Diagnostics"}], max_rows: 2000n,
  }, options);
  checkAbort(options);
  const [answer] = reply;
  if (reply.length !== 1 || !answer?.revision || !answer.compiler_id || !answer.include_tests) {
    throw problem("invalid", "Incomplete workspace reply.");
  }
  const report = {members: [], diagnostics: [], truncated: false};
  const missing = new Set([...members.map(m => m.directory), ...roots.map(root => "@" + root)]);
  const seen = new Set();
  for (const member of answer.members) {
    if (seen.has(member.directory)) throw problem("invalid", "Duplicate compiler coverage row.");
    seen.add(member.directory);
    missing.delete(member.directory);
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
  return report;
}

export async function checkRevision(client, compiler, rev, options) {
  if (!compiler) throw problem("forbidden", "No compiler is attached.");
  const tree = await client.revision(rev, options);
  const locks = tree.filter(e => /(^|\/)hirsel\.lock$/.test(e.path));
  if (!locks.length) throw problem("missing", "This revision contains no frozen Hirsel workspace.");
  const result = {rev, members: [], diagnostics: [], truncated: false};
  for (const lock of locks) {
    checkAbort(options);
    const base = lock.path.slice(0, -"hirsel.lock".length);
    try {
      const report = await workspace(client, compiler, tree, base, lock, options);
      result.members.push(...report.members);
      result.diagnostics.push(...report.diagnostics);
      result.truncated ||= report.truncated;
    } catch (error) {
      if (error.code === "cancelled") throw error;
      result.members.push({package: base || ".", coverage: "unavailable", reason: error.message});
    }
  }
  return result;
}
