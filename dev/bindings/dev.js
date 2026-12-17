import {Codebase} from "./codebase.js";
import {inspectLock} from "./locks.js";
import {checkDraft, checkRevision, queryRevision} from "./analysis.js";

// The Dev client is the Codebase plus an optional owner compiler. Agents run
// in their own application, so nothing here holds an agent credential.
export class Dev extends Codebase {
  constructor(wire, principal, project, compiler) {
    super(wire, principal, project);
    this.compiler = compiler;
  }

  async session() {
    const session = await super.session();
    if (this.compiler) session.operations.push("compiler.check", "compiler.draft", "compiler.query");
    return session;
  }

  inspectLock(bytes, options) {
    return inspectLock(this.compiler, bytes, options);
  }

  check(rev, options) {
    return checkRevision(this, this.compiler, rev, options);
  }

  checkDraft(rev, writes, options) {
    return checkDraft(this, this.compiler, rev, writes, options);
  }

  query(rev, question, options) {
    return queryRevision(this, this.compiler, rev, question, options);
  }

  async close() {
    await Promise.all([this.compiler?.close(), super.close()]);
  }
}
