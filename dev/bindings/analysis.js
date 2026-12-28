import {checkAbort, count, decoder, encoder, optional, problem, word} from "./wire.js";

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
  const key = span.file === "hirsel.hdata" ? directory + "/" + span.file : span.file;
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

const directory = d => d === "." ? "ws" : "ws/" + d;
const manifest = /(^|\/)hirsel\.(hdata|lock|test\.lock)$/;
const sourceLimit = 1572864;

// The member that owns a workspace-relative name, or null when no declared
// member does. The workspace manifest always belongs to the root.
function place(name, dirs) {
  const owner = dirs.filter(d => d !== "." && name.startsWith(d + "/"))
    .sort((a, b) => b.length - a.length)[0] ?? ".";
  if (owner === "." && !dirs.includes(".") && name !== "hirsel.hdata") return null;
  return {owner, path: owner === "." ? name : name.slice(owner.length + 1)};
}

async function workspace(client, compiler, entries, base, scope, options, question, drafts = []) {
  const {dirs, roots, names} = scope;
  const parts = new Map(dirs.map(dir => [dir, []]));
  const files = new Map();
  if (!parts.has(".")) parts.set(".", []);
  let size = 0;
  const admit = (name, content) => {
    size += content.byteLength + encoder.encode(name).length + 16;
    if (size > sourceLimit) throw problem("too_large", "Workspace sources exceed the browser call limit.");
  };
  for (const entry of entries) {
    if (!entry.path.startsWith(base)) continue;
    const name = entry.path.slice(base.length);
    if (!name.endsWith(".hirsel") && !/(^|\/)hirsel\.hdata$/.test(name)) continue;
    const at = place(name, dirs);
    if (!at) continue;
    const content = await input(client, entry, options);
    admit(name, content);
    parts.get(at.owner).push({path: at.path, content});
    files.set(directory(at.owner) + "/" + at.path, {path: entry.path, content});
  }
  // Unsaved edits apply over the saved snapshot; diagnostics map onto the edited bytes.
  const changes = drafts.map(draft => {
    const name = draft.path.slice(base.length);
    const {owner, path} = place(name, dirs);
    const key = directory(owner) + "/" + path;
    if (draft.delete) {
      files.delete(key);
      return {tag: "Delete", value: {directory: directory(owner), path}};
    }
    admit(name, draft.bytes);
    files.set(key, {path: draft.path, content: draft.bytes});
    return {tag: "Put", value: {directory: directory(owner), file: {path, content: draft.bytes}}};
  });
  const members = [...parts.keys()].sort().map(d => ({directory: directory(d), files: parts.get(d)}));
  const query = question ? namedQuery(question, files, base) : {tag: "Diagnostics"};
  checkAbort(options);
  const request = {
    members, roots, include_tests: true, changes, queries: [query], max_rows: 2000n,
  };
  let reply;
  try {
    reply = await compiler.call("analyze", request, options);
  } catch (error) {
    if (error.code !== "evicted") throw error;
    checkAbort(options);
    reply = await compiler.call("analyze", request, options);
  }
  checkAbort(options);
  const [answer] = reply;
  if (reply.length !== 1 || !answer?.revision || !answer.compiler_id || !answer.target || answer.include_tests !== true) {
    throw problem("invalid", "Incomplete workspace reply.");
  }
  const report = {members: [], diagnostics: [], truncated: false,
                  snapshot: answer.revision, compiler: answer.compiler_id, target: answer.target};
  const missing = new Set(names.keys());
  for (const member of answer.members) {
    if (!missing.delete(member.directory)) throw problem("invalid", "Unexpected or duplicate compiler coverage row.");
    if (member.identity !== names.get(member.directory)) throw problem("invalid", "Compiler package identity differs from the frozen lock.");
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
    return {...report, workspace: base.slice(0, -1) || ".",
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
    return {tag: q.kind, value: {path, offset}};
  }
  const name = q.symbol?.trim();
  if (!name) throw problem("invalid", "Select a name in the editor or type a symbol.");
  if (q.kind === "Dependents") return {tag: q.kind, value: {name, transitive: Boolean(q.transitive)}};
  if (q.kind === "Authority" || q.kind === "References") return {tag: q.kind, value: name};
  throw problem("invalid", "Unknown compiler query.");
}

export async function queryRevision(client, compiler, rev, question, options) {
  if (!compiler) throw problem("forbidden", "No compiler is attached.");
  const tree = await client.revision(rev, options);
  const locks = frozen(tree)
    .filter(({base}) => question.path.startsWith(base)).sort((a, b) => b.base.length - a.base.length);
  if (!locks.length) throw problem("missing", "There is no frozen workspace for this file.");
  const {base, lock} = locks[0];
  const scope = await client.inspectLock(await input(client, lock, options), options);
  return {rev, ...await workspace(client, compiler, tree, base, scope, options, question)};
}

const frozen = tree => tree.filter(e => /(^|\/)hirsel\.lock$/.test(e.path))
  .map(lock => ({lock, base: lock.path.slice(0, -"hirsel.lock".length)}));

// One workspace's rows. A failure anywhere marks every declared entry
// unavailable so a refusal can never read as a clean verdict.
async function gather(result, unit, index, total, options, run) {
  checkAbort(options);
  const {base} = unit;
  const label = base.slice(0, -1) || ".";
  options?.progress?.({index, total, workspace: label});
  try {
    if (unit.error) throw unit.error;
    const report = await run();
    result.workspaces.push({workspace: label, lock: unit.lock.file, snapshot: report.snapshot,
                            compiler: report.compiler, target: report.target});
    result.members.push(...report.members.map(row => ({...row, workspace: label})));
    result.diagnostics.push(...report.diagnostics);
    result.truncated ||= report.truncated;
  } catch (error) {
    checkAbort(options);
    if (error.code === "cancelled") throw error;
    const names = unit.scope ? unit.scope.names.values() : [base || "."];
    for (const name of names) {
      result.members.push({workspace: label, package: name || (base || ".") + " (workspace)",
                           coverage: "unavailable", reason: error.message});
    }
  }
}

export async function checkRevision(client, compiler, rev, options) {
  if (!compiler) throw problem("forbidden", "No compiler is attached.");
  const tree = await client.revision(rev, options);
  const units = frozen(tree);
  if (!units.length) throw problem("missing", "This revision contains no frozen Hirsel workspace.");
  const result = {rev, workspaces: [], members: [], diagnostics: [], truncated: false};
  for (const [index, unit] of units.entries()) {
    await gather(result, unit, index + 1, units.length, options, async () => {
      unit.scope = await client.inspectLock(await input(client, unit.lock, options), options);
      return workspace(client, compiler, tree, unit.base, unit.scope, options);
    });
  }
  return result;
}

// Unsaved compiler sources, validated before anything is read. Other files
// cannot change a verdict and are ignored; a manifest or lock edit would need
// an inventory the saved revision does not freeze.
function sources(writes) {
  if (!Array.isArray(writes)) throw problem("invalid", "Supply the draft as a list of writes.");
  if (writes.length > 256) throw problem("too_large", "A change can save at most 256 paths at once.");
  const seen = new Set(), drafts = [];
  let size = 0;
  for (const write of writes) {
    const path = write?.path;
    if (typeof path !== "string" || !path) throw problem("invalid", "Each draft write names a path.");
    if (seen.has(path)) throw problem("invalid", "The draft writes " + path + " twice.");
    seen.add(path);
    if (!path.endsWith(".hirsel") && !manifest.test(path)) continue;
    if (/[\\\0]/.test(path) || path.split("/").some(part => !part || part === "." || part === "..")) {
      throw problem("invalid", "Invalid draft path " + path + ".");
    }
    if (manifest.test(path)) {
      throw problem("invalid", "Save " + path + " before checking: a draft check uses the saved manifests and lock.");
    }
    if (write.delete) {
      drafts.push({path, delete: true});
      continue;
    }
    if (write.kind === "symlink") throw problem("invalid", "A compiler input is a symbolic link.");
    if (write.kind !== "file" && write.kind !== "executable") throw problem("invalid", "Unknown kind for " + path + ".");
    if (!(write.bytes instanceof Uint8Array)) throw problem("invalid", "The draft of " + path + " has no bytes.");
    size += write.bytes.byteLength;
    if (size > sourceLimit) throw problem("too_large", "Draft sources exceed the browser call limit.");
    // Capture the exact selection before the first asynchronous Codebase read.
    drafts.push({path, bytes: new Uint8Array(write.bytes)});
  }
  if (!drafts.length) throw problem("invalid", "The draft changes no Hirsel source.");
  return drafts;
}

export async function checkDraft(client, compiler, rev, writes, options) {
  if (!compiler) throw problem("forbidden", "No compiler is attached.");
  const drafts = sources(writes);
  const tree = await client.revision(rev, options);
  const saved = new Set(tree.map(entry => entry.path));
  for (const draft of drafts) {
    if (draft.delete && !saved.has(draft.path)) throw problem("missing", draft.path + " is not in the saved revision.");
  }
  const units = frozen(tree).filter(({base}) => drafts.some(d => d.path.startsWith(base)));
  for (const unit of units) {
    checkAbort(options);
    try {
      unit.scope = await client.inspectLock(await input(client, unit.lock, options), options);
    } catch (error) {
      checkAbort(options);
      if (error.code === "cancelled") throw error;
      unit.error = error;
    }
  }
  // A workspace whose lock cannot be read may own an edit; it reports unavailable.
  const owns = (unit, draft) => draft.path.startsWith(unit.base)
    && (unit.error || place(draft.path.slice(unit.base.length), unit.scope.dirs));
  for (const draft of drafts) {
    if (!units.some(unit => owns(unit, draft))) {
      throw problem("invalid", draft.path + " is not in a declared member of a frozen workspace.");
    }
  }
  const affected = units.filter(unit => drafts.some(draft => owns(unit, draft)));
  const result = {rev, workspaces: [], members: [], diagnostics: [], truncated: false};
  for (const [index, unit] of affected.entries()) {
    await gather(result, unit, index + 1, affected.length, options, () =>
      workspace(client, compiler, tree, unit.base, unit.scope, options, null,
                drafts.filter(draft => owns(unit, draft))));
  }
  return result;
}
