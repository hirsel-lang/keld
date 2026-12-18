// Code editor: a native textarea over highlight and mark layers.
// The textarea keeps native selection, IME, undo and accessibility.

import { h } from "../../../web/lib/dom.js";
import { tokenize } from "../lib/hirsel.js";

const HIGHLIGHT_LIMIT = 400_000; // characters

function esc(s) {
  return s.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

/** Highlighted HTML for text. Tokens come from our tokenizer; text is escaped. */
export function highlightHTML(text, lang) {
  if (text.length > HIGHLIGHT_LIMIT) return esc(text);
  const toks = tokenize(text, lang);
  let out = "", at = 0;
  for (const [s, e, cls] of toks) {
    if (s > at) out += esc(text.slice(at, s));
    out += `<span class="t-${cls}">${esc(text.slice(s, e))}</span>`;
    at = e;
  }
  return out + esc(text.slice(at));
}

function marksHTML(text, marks) {
  const sorted = marks.filter((m) => m.end >= m.start).sort((a, b) => a.start - b.start);
  let out = "", at = 0;
  for (const m of sorted) {
    const s = Math.max(m.start, at);
    const e = Math.max(m.end, s);
    if (s > at) out += esc(text.slice(at, s));
    // zero-width ranges still get a visible sliver
    const body = e > s ? esc(text.slice(s, e)) : "​";
    out += `<mark class="m-${m.cls}">${body}</mark>`;
    at = e;
  }
  return out + esc(text.slice(at));
}

export function createEditor({ onInput, onSelect, hintId }) {
  const lines = h("pre", { class: "ed-lines", "aria-hidden": "true" });
  const gutter = h("div", { class: "ed-gutter", "aria-hidden": "true" }, lines);
  const marks = h("pre", { class: "ed-layer ed-marks", "aria-hidden": "true" });
  const hl = h("pre", { class: "ed-layer ed-hl", "aria-hidden": "true" });
  const input = h("textarea", {
    class: "ed-input",
    spellcheck: "false",
    wrap: "off",
    autocapitalize: "off",
    autocomplete: "off",
    autocorrect: "off",
    "aria-describedby": hintId,
    "aria-multiline": "true",
    dataset: { focusKey: "editor" },
  });
  const body = h("div", { class: "ed-body" }, marks, hl, input);
  const el = h("div", { class: "ed" }, gutter, body);

  let lang = "plain";
  let markList = [];
  let lineMarks = new Map();
  let frame = 0;
  let escaped = false;
  let lineCount = 0;

  function paintLines(force) {
    const n = input.value.split("\n").length;
    if (!force && n === lineCount) return;
    lineCount = n;
    let s = "";
    for (let i = 1; i <= n; i++) {
      const m = lineMarks.get(i);
      s += m ? `<span class="ln ln-${m}">${i}</span>\n` : `${i}\n`;
    }
    lines.innerHTML = s;
  }

  function paint() {
    frame = 0;
    const text = input.value;
    hl.innerHTML = highlightHTML(text, lang) + "\n";
    marks.innerHTML = markList.length ? marksHTML(text, markList) + "\n" : "";
    paintLines(false);
  }

  function schedule() {
    if (frame) return;
    frame = (globalThis.requestAnimationFrame || ((f) => setTimeout(f, 16)))(paint);
  }

  function sync() {
    const x = input.scrollLeft, y = input.scrollTop;
    hl.style.transform = marks.style.transform = `translate(${-x}px, ${-y}px)`;
    lines.style.transform = `translateY(${-y}px)`;
  }

  function insert(text, replaceStart, replaceEnd) {
    input.focus();
    if (replaceStart !== undefined) input.setSelectionRange(replaceStart, replaceEnd);
    let ok = false;
    try { ok = document.execCommand && document.execCommand("insertText", false, text); } catch { ok = false; }
    if (!ok) {
      input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  function lineStartOf(i) {
    return input.value.lastIndexOf("\n", i - 1) + 1;
  }

  function indentLines(out) {
    const v = input.value;
    const s = lineStartOf(input.selectionStart);
    let e = input.selectionEnd;
    if (e > s && v[e - 1] === "\n") e--;
    const endLine = v.indexOf("\n", e);
    const stop = endLine < 0 ? v.length : endLine;
    const block = v.slice(s, stop);
    const next = out
      ? block.replace(/^( {1,4}|\t)/gm, "")
      : block.replace(/^/gm, "    ");
    if (next === block) return;
    insert(next, s, stop);
    input.setSelectionRange(s, s + next.length);
  }

  input.addEventListener("input", () => {
    schedule();
    onInput && onInput(input.value);
  });
  input.addEventListener("scroll", sync);
  const reportSelection = () => onSelect && onSelect({ start: input.selectionStart, end: input.selectionEnd });
  input.addEventListener("select", reportSelection);
  input.addEventListener("keyup", reportSelection);
  input.addEventListener("mouseup", reportSelection);
  input.addEventListener("focus", reportSelection);
  input.addEventListener("blur", () => { escaped = false; el.classList.remove("ed-escaped"); });

  input.addEventListener("keydown", (e) => {
    if (e.isComposing || input.readOnly) {
      if (e.key === "Escape") { escaped = true; el.classList.add("ed-escaped"); }
      return;
    }
    if (e.key === "Escape") {
      escaped = true;
      el.classList.add("ed-escaped");
      return;
    }
    if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (escaped) { escaped = false; el.classList.remove("ed-escaped"); return; }
      e.preventDefault();
      const multi = input.value.slice(input.selectionStart, input.selectionEnd).includes("\n");
      if (e.shiftKey || multi) indentLines(e.shiftKey);
      else insert("    ");
      return;
    }
    escaped = false;
    el.classList.remove("ed-escaped");
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const v = input.value;
      const s = lineStartOf(input.selectionStart);
      const lead = /^[ \t]*/.exec(v.slice(s, input.selectionStart))[0];
      const before = v.slice(0, input.selectionStart).trimEnd();
      const extra = /[{([]$/.test(before) ? "    " : "";
      e.preventDefault();
      insert("\n" + lead + extra);
    }
  });

  return {
    el,
    input,
    setDoc({ text, readOnly, language, label, keepScroll }) {
      lang = language || "plain";
      const y = input.scrollTop, x = input.scrollLeft;
      if (input.value !== text) input.value = text;
      input.readOnly = Boolean(readOnly);
      input.setAttribute("aria-label", label);
      el.classList.toggle("ed-readonly", Boolean(readOnly));
      lineCount = -1;
      paint();
      if (keepScroll) { input.scrollTop = y; input.scrollLeft = x; }
      else { input.scrollTop = 0; input.scrollLeft = 0; input.setSelectionRange(0, 0); }
      sync();
    },
    setMarks(list) {
      markList = list;
      lineMarks = new Map();
      for (const m of list) if (m.line && (!lineMarks.has(m.line) || m.cls === "error")) lineMarks.set(m.line, m.cls);
      lineCount = -1;
      paint();
    },
    reveal(start, end) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(start, end);
      const before = input.value.slice(0, start);
      const line = before.split("\n").length - 1;
      const lh = parseFloat(getComputedStyle(input).lineHeight) || 20;
      const target = line * lh - input.clientHeight / 3;
      input.scrollTop = Math.max(0, target);
      sync();
      reportSelection();
    },
    focus() { input.focus(); },
    selection() { return { start: input.selectionStart, end: input.selectionEnd }; },
    value() { return input.value; },
  };
}
