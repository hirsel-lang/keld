import { sameRef } from "./digest.js";
export { sameRef };

const utf8 = new TextEncoder();
export const handoffName = (name) => Boolean(name) && utf8.encode(name).length <= 128 && !/[\s\u0000-\u001f\u007f\\]/.test(name);

// A fragment selects an existing review. Never use it to create a change,
// choose a server, authorize a write, or select a different generation.
export function parseReview(hash) {
  if (typeof hash !== "string" || hash.length > 2048 || !hash.startsWith("#review=")) return null;
  let value;
  try { value = JSON.parse(decodeURIComponent(hash.slice(8))); } catch { return null; }
  const {change, tip, proposal} = value ?? {};
  if (typeof change !== "string" || !handoffName(change) || Object.keys(value).length !== 3 ||
      typeof tip?.rev !== "string" || !/^[0-9a-f]{64}$/.test(tip.rev) || Object.keys(tip).length !== 2 ||
      typeof tip.generation !== "string" || !/^(0|[1-9][0-9]*)$/.test(tip.generation) ||
      !Number.isSafeInteger(Number(tip.generation)) ||
      !(proposal === null || (Number.isSafeInteger(proposal) && proposal >= 0))) return null;
  return {change, tip: {rev: tip.rev, generation: Number(tip.generation)}, proposal};
}
export function matchesProposal(change, p) {
  return Boolean(change && p && p.id === change.proposal && p.change === change.name && p.target === change.target &&
    sameRef(p.tip, change.tip) && sameRef(p.base, change.base) &&
    ((p.state === "pending" && change.state === "proposed") || (p.state === "landed" && change.state === "landed")));
}

export function reviewLink(view, item) {
  if (typeof view !== "string" || /[?#\s\\]/.test(view) || !item?.tip) return null;
  let url;
  try { url = new URL(view); } catch { return null; }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.hostname.endsWith(".localhost");
  if (!(url.protocol === "https:" || (local && url.protocol === "http:")) ||
      url.username || url.password || url.port === "0" || url.pathname !== "/") return null;
  const {change, tip: {rev, generation}, proposal} = item;
  url.hash = "review=" + encodeURIComponent(JSON.stringify({change, tip: {rev, generation}, proposal}));
  return parseReview(url.hash) ? url.href : null;
}
