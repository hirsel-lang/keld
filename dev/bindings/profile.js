import {endpoint, principal, problem} from "./wire.js";

// The file is local to the person connecting. Nothing in a published release
// chooses a credential or supplies a second address for an attached agent.
export function profile(text, origin) {
  let data;
  try { data = JSON.parse(text); }
  catch { throw problem("invalid", "Choose a connection file made by ./run connect."); }
  if (data?.version !== 1 || typeof data.project !== "string" || !data.project.trim()
      || data.browser !== origin || origin === "null") {
    throw problem("invalid", "This file is for a different workspace address or version.");
  }
  const codebase = {
    url: endpoint(data.codebase?.url), token: data.codebase?.token,
    sub: principal(data.codebase?.token, "codebase"),
  };
  if (new URL(codebase.url).host === new URL(origin).host) {
    throw problem("invalid", "Codebase needs its own address.");
  }
  let agent;
  if (data.agent) {
    const {url, token, access} = data.agent;
    const sub = principal(token, "agent");
    const role = principal(access, "codebase");
    if (codebase.sub !== "owner" || !role.startsWith("agent:") || role.length <= 6
        || sub !== role.slice(6) || endpoint(url) === codebase.url
        || new URL(url).host === new URL(origin).host) {
      throw problem("forbidden", "Choose a separate credential for this coding agent.");
    }
    agent = {url: endpoint(url), token, access};
  }
  let compiler;
  if (data.compiler) {
    const {url, token, access} = data.compiler;
    const host = new URL(endpoint(url)).host;
    const used = [origin, codebase.url, agent?.url].filter(Boolean).map(u => new URL(u).host);
    if (codebase.sub !== "owner" || principal(token, "compiler") !== "dev" || used.includes(host)) {
      throw problem("forbidden", "Choose a separate compiler address and analysis credential.");
    }
    compiler = {url: endpoint(url), token};
    if (access !== undefined) {
      if (!agent || principal(access, "compiler") !== principal(agent.access, "codebase")) {
        throw problem("forbidden", "Choose a compiler credential for the same coding agent.");
      }
      compiler.access = access;
    }
  }
  return {project: data.project, codebase, agent, compiler};
}
