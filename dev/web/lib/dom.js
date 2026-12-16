// Small DOM helpers. All text goes through textContent; no HTML strings from data.

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style" && typeof v === "object") {
        // setProperty, because assigning "--name" as a property is silently ignored.
        for (const [p, x] of Object.entries(v)) el.style.setProperty(p.startsWith("--") ? p : p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), x);
      }
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k === "value") el.value = v;
      else if (k === "checked" || k === "disabled" || k === "readOnly" || k === "hidden") el[k] = Boolean(v);
      else el.setAttribute(k, v === true ? "" : String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

/**
 * A bracket command: [LABEL key]. Brackets are decorative and hidden from
 * assistive technology; the label is the accessible name.
 */
export function cmd(label, onClick, opts = {}) {
  const b = h(
    "button",
    {
      type: "button",
      class: "cmd" + (opts.tone ? ` cmd-${opts.tone}` : "") + (opts.class ? ` ${opts.class}` : ""),
      onClick,
      disabled: opts.disabled,
      title: opts.title,
      "aria-keyshortcuts": opts.keys,
      "aria-describedby": opts.describedby,
      "aria-pressed": opts.pressed === undefined ? undefined : String(Boolean(opts.pressed)),
      dataset: opts.key ? { focusKey: opts.key } : undefined,
    },
    h("span", { class: "cmd-label" }, label, opts.hint ? h("kbd", { class: "cmd-hint", "aria-hidden": "true" }, opts.hint) : null),
  );
  return b;
}

/** Replace children, restoring focus to the element with the same data-focus-key. */
export function swap(container, ...children) {
  const active = document.activeElement;
  const key = active && container.contains(active) ? active.dataset.focusKey : null;
  container.replaceChildren();
  append(container, children);
  if (key) {
    const again = container.querySelector(`[data-focus-key="${CSS.escape(key)}"]`);
    if (again) again.focus({ preventScroll: true });
  }
}

export function rule(label, aside) {
  return h(
    "div",
    { class: "rule" },
    h("span", { class: "rule-label" }, label),
    h("span", { class: "rule-line", "aria-hidden": "true" }),
    aside === undefined || aside === null ? null : h("span", { class: "rule-aside" }, aside),
  );
}

export function isMac() {
  return /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || "");
}

export function modKey() {
  return isMac() ? "⌘" : "Ctrl+";
}

export function relTime(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.round((now - t) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(t).toISOString().slice(0, 10);
}

export function clock(date = new Date()) {
  return date.toTimeString().slice(0, 8);
}
