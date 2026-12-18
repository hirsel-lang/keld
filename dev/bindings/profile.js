import {endpoint, principal, problem} from "./wire.js";

const FIELDS = ["conversationView", "browser", "codebase", "compiler", "project", "version"];
const PLACE = ["token", "url"];
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

const own = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).every(key => keys.includes(key));

// The Conversation page Dev may open in a separate tab. Like a Place address it is
// secure unless it is loopback, and it carries no credential or fragment.
function view(input) {
  let url;
  try { url = new URL(input); } catch { url = null; }
  const local = url && (LOOPBACK.includes(url.hostname) || url.hostname.endsWith(".localhost"));
  if (typeof input !== "string" || !url || !(url.protocol === "https:" || (url.protocol === "http:" && local))
      || url.username || url.password || url.port === "0" || url.pathname !== "/" || /[?#\s\\]/.test(input)) {
    throw problem("invalid", "The Conversation address must be a secure web address without credentials.");
  }
  return url.href;
}

// The file is local to the person connecting. It names this page, one Codebase
// and, for the owner, a compiler. Agents keep their own sign-in, so a file
// that still grants an agent credential is refused.
export function profile(text, origin) {
  let data;
  try { data = JSON.parse(text); }
  catch { throw problem("invalid", "Choose a valid Dev connection file."); }
  if (data && typeof data === "object" && Object.hasOwn(data, "agent")) {
    throw problem("invalid", "This file grants an agent credential. Use a Dev connection file.");
  }
  if (!own(data, FIELDS) || data.version !== 1 || typeof data.project !== "string" || !data.project.trim()
      || data.browser !== origin || origin === "null") {
    throw problem("invalid", "This file is for a different workspace address or version.");
  }
  if (!own(data.codebase, PLACE) || (data.compiler !== undefined && !own(data.compiler, PLACE))) {
    throw problem("invalid", "This file is for a different workspace address or version.");
  }
  const codebase = {
    url: endpoint(data.codebase.url), token: data.codebase.token,
    sub: principal(data.codebase.token, "codebase"),
  };
  const page = new URL(origin).host;
  if (new URL(codebase.url).host === page) throw problem("invalid", "Codebase needs its own address.");
  let compiler;
  if (data.compiler !== undefined) {
    const url = endpoint(data.compiler.url);
    const host = new URL(url).host;
    if (codebase.sub !== "owner" || principal(data.compiler.token, "compiler") !== "dev"
        || host === page || host === new URL(codebase.url).host) {
      throw problem("forbidden", "Choose a separate compiler address and analysis credential.");
    }
    compiler = {url, token: data.compiler.token};
  }
  const conversationView = data.conversationView === undefined ? undefined : view(data.conversationView);
  if (conversationView && [page, new URL(codebase.url).host, compiler && new URL(compiler.url).host]
    .includes(new URL(conversationView).host)) {
    throw problem("invalid", "Conversation needs its own address.");
  }
  return {project: data.project, codebase, compiler, conversationView};
}
