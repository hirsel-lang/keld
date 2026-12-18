import { sameRef } from "./digest.js";

export function changedBetween(fromEntries, toEntries) {
  const from = new Map(fromEntries.map((e) => [e.path, e]));
  const to = new Map(toEntries.map((e) => [e.path, e]));
  const out = [];
  for (const [p, e] of to) {
    const f = from.get(p);
    if (!f) out.push({ path: p, status: "+", a: null, b: e });
    else if (f.file !== e.file || f.kind !== e.kind) out.push({ path: p, status: "M", a: f, b: e });
  }
  for (const [p, f] of from) if (!to.has(p)) out.push({ path: p, status: "−", a: f, b: null });
  return out.sort((x, y) => (x.path < y.path ? -1 : 1));
}

export function changeSummary(files) {
  const counts = {"+": 0, "−": 0, M: 0};
  for (const file of files) counts[file.status]++;
  return counts["+"] + " added · " + counts.M + " modified · " + counts["−"] + " removed";
}

export function landingReview(proposal, requestId, check) {
  const request = Object.freeze({
    target: proposal.target, expected: Object.freeze({...proposal.base}), proposal: proposal.id, requestId,
  });
  return Object.freeze({
    change: proposal.change, tip: Object.freeze({...proposal.tip}), proposer: proposal.proposer, check, request,
  });
}

export function matchesReview(proposal, review) {
  const {request} = review;
  return Boolean(proposal && proposal.change === review.change && proposal.id === request.proposal &&
    proposal.target === request.target && proposal.proposer === review.proposer &&
    sameRef(proposal.tip, review.tip) && sameRef(proposal.base, request.expected));
}

export function confirmsLanding(head, review) {
  return head.rev === review.tip.rev && head.generation === review.request.expected.generation + 1;
}

export function conversationLink(view, {change, tip, selections = []}) {
  const url = new URL(view);
  url.hash = "context=" + encodeURIComponent(JSON.stringify({
    change, tip: {rev: tip.rev, generation: String(tip.generation)}, selections,
  }));
  return url.href;
}
