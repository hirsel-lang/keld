// Accounts owns the provider key. This page only reads the allowance and asks
// the owner Place to review or change it. The page never handles a provider key.
export const LIMIT = 1000;
const POLL_MS = 20000;
const STATES = new Set(["Disconnected", "Enabled", "Paused"]);
const number = new Intl.NumberFormat("en");
const clock = new Intl.DateTimeFormat("en", {hour: "2-digit", minute: "2-digit", second: "2-digit"});

export function problem(code, message) {
  return Object.assign(new Error(message), {code});
}

// Mirrors inference.valid_model: one provider/model pair of plain ASCII.
export function validModel(model) {
  return typeof model === "string" && model.length <= 160 && /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(model);
}

export function requests(text) {
  const t = String(text ?? "").trim();
  if (!/^[0-9]{1,4}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= LIMIT ? n : null;
}

function exact(value) {
  if (typeof value === "bigint" && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  if (Number.isSafeInteger(value) && value >= 0) return value;
  throw problem("unavailable", "Accounts sent a status this page cannot read.");
}

export function decodeStatus(raw) {
  const state = raw?.state?.tag;
  const model = raw?.offer?.model;
  if (!STATES.has(state) || !validModel(model)) {
    throw problem("unavailable", "Accounts sent a status this page cannot read.");
  }
  const status = {state, model, generation: exact(raw.offer.generation), limit: exact(raw.limit), used: exact(raw.used)};
  if (status.used > status.limit || status.limit > LIMIT || (state === "Disconnected") !== (status.limit === 0)) {
    throw problem("unavailable", "Accounts reported an inconsistent allowance.");
  }
  return status;
}

export const actions = {
  allow: (model, calls) => ({tag: "Allow", value: {model, calls: BigInt(calls)}}),
  pause: () => ({tag: "Pause"}),
  resume: () => ({tag: "Resume"}),
  disconnect: () => ({tag: "Disconnect"}),
};

export function link(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.hostname.endsWith(".localhost");
    if ((url.protocol === "https:" || (url.protocol === "http:" && loopback)) && !url.username && !url.password) return url.href;
  } catch {}
  return null;
}

export function readProfile(profile) {
  const sub = profile?.accounts?.sub;
  if (sub !== "owner" && sub !== "viewer") throw problem("forbidden", "Use an owner or viewer sign-in for Accounts.");
  return {
    owner: sub === "owner",
    providerReady: profile.providerReady === true,
    home: link(profile.home),
    agents: link(profile.conversationView),
  };
}

const svg = (doc, d) => {
  const ns = "http://www.w3.org/2000/svg";
  const icon = doc.createElementNS(ns, "svg");
  for (const [k, v] of Object.entries({width: 16, height: 16, viewBox: "0 0 24 24", fill: "none",
    stroke: "currentColor", "stroke-width": 1.8, "aria-hidden": "true"})) icon.setAttribute(k, v);
  const path = doc.createElementNS(ns, "path");
  path.setAttribute("d", d);
  icon.append(path);
  return icon;
};

export class Accounts {
  constructor(root, profile, connect, {poll = POLL_MS} = {}) {
    this.root = root;
    this.doc = root.ownerDocument;
    this.who = readProfile(profile);
    this.connect = connect;
    this.poll = poll;
    this.status = null;
    this.wire = null;
    this.link = "connecting";
    this.busy = false;
    this.seq = 0;
    this.review = null;
    this.dropping = null;
    this.unsure = null;
    this.closed = false;
    this.build();
  }

  h(tag, props = {}, ...kids) {
    const node = this.doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : String(v));
    }
    node.append(...kids.flat().filter(x => x != null && x !== false));
    return node;
  }

  button(label, cls, onclick) {
    return this.h("button", {type: "button", class: cls, onclick}, label);
  }

  build() {
    const {h, who} = {h: this.h.bind(this), who: this.who};
    const brand = who.home
      ? h("a", {class: "brand", href: who.home, "aria-label": "Hirsel OS home"})
      : h("span", {class: "brand"});
    brand.append(h("img", {src: "mark.svg", alt: "", width: 34, height: 22}), "HIRSEL", h("span", {}, "/"), "OS");
    this.live = h("div", {class: "live", role: "status"}, "Connecting");
    this.refresh = h("button", {type: "button", class: "square", "aria-label": "Refresh status", title: "Refresh status",
      onclick: () => this.wire && this.link !== "closed" ? this.read(true) : this.retry()}, svg(this.doc, "M21 5v6h-6M3 19v-6h6M4 8a9 9 0 0 1 16-1l1 4M3 13l1 4a9 9 0 0 0 16-1"));
    this.alert = h("div", {class: "alert", role: "alert", hidden: true});
    this.notice = h("p", {class: "notice", role: "status", "aria-live": "polite"});

    this.badge = h("span", {class: "badge"}, "Loading");
    this.lede = h("p", {class: "lede"}, "Reading the allowance…");
    this.facts = h("dl", {class: "facts", hidden: true});
    this.bar = h("span");
    this.meter = h("div", {class: "meter", role: "meter", "aria-label": "Requests used", "aria-valuemin": 0, hidden: true}, this.bar);
    this.controls = h("div", {class: "controls", hidden: true});

    this.form = who.owner && who.providerReady ? this.allowForm() : null;
    const locked = !who.providerReady
      ? h("p", {class: "locked"}, h("strong", {}, "Read only. "), "An administrator must configure OpenRouter on this host before the owner can change the allowance.")
      : !who.owner && h("p", {class: "locked"}, h("strong", {}, "View only. "), "The owner manages this allowance.");

    this.allowance = h("section", {class: "card allowance", "aria-labelledby": "acct-or"},
      h("div", {class: "card-head"},
        h("span", {class: "icon or", "aria-hidden": "true"}, "OR"),
        h("div", {class: "title"}, h("p", {class: "eyebrow"}, "Model provider"), h("h2", {id: "acct-or"}, "OpenRouter")),
        this.badge),
      h("div", {class: "card-body"}, this.lede, this.facts, this.meter,
        who.providerReady && h("p", {class: "fine"}, "One message can use several requests. OpenRouter bills the account configured on this host."),
        this.controls, this.form, locked));

    this.signIn = h("h2", {id: "acct-access", class: "small"});
    const access = h("aside", {class: "card", "aria-labelledby": "acct-access"},
      h("div", {class: "card-body"},
        h("p", {class: "eyebrow"}, "Hirsel OS sign-in"), this.signIn,
        h("p", {class: "lede"}, who.providerReady
          ? "You can create agents and write drafts without a model. Sending a message needs an active allowance."
          : "Agent sending is off. You can create agents and write drafts."),
        who.agents && h("a", {class: "ghost", href: who.agents, target: "_blank", rel: "noopener noreferrer"},
          "Open Conversation", h("span", {class: "arrow", "aria-hidden": "true"}, "↗"))));

    this.checked = h("span");
    this.page = h("div", {class: "acct"},
      h("header", {}, h("div", {class: "top"}, brand, h("span", {class: "divider"}), h("span", {class: "location"}, "Accounts"),
        this.live, this.refresh)),
      h("div", {class: "page"},
        h("div", {class: "heading"},
          h("div", {}, h("h1", {}, "Accounts"), h("p", {class: "sub"}, "Your sign-in and model access for agents.")),
          h("span", {class: "role", "data-owner": who.owner ? "yes" : "no"}, who.owner ? "Owner" : "View only")),
        this.alert, this.notice,
        h("div", {class: "grid"}, this.allowance, access),
        h("footer", {}, h("span", {}, "HIRSEL OS · ACCOUNTS"), this.checked)));
    this.root.replaceChildren(this.page);
  }

  allowForm() {
    const h = this.h.bind(this);
    this.model = h("input", {id: "acct-model", name: "model", autocomplete: "off", spellcheck: "false", maxlength: 160,
      placeholder: "provider/model", required: true, "aria-describedby": "acct-model-hint", oninput: () => this.edited()});
    this.calls = h("input", {id: "acct-calls", name: "calls", inputmode: "numeric", autocomplete: "off", maxlength: 4,
      placeholder: "1–1000", required: true, "aria-describedby": "acct-calls-hint", oninput: () => this.edited()});
    this.formTitle = h("h3", {}, "Allow requests");
    this.formHint = h("p", {class: "hint", id: "acct-form-hint"});
    this.reviewBox = h("div", {class: "review", hidden: true, role: "group", "aria-label": "Confirm allowance"});
    this.reviewButton = h("button", {type: "submit", class: "primary"}, "Review");
    return h("form", {class: "allow", novalidate: true, onsubmit: e => { e.preventDefault(); this.prepare(); }},
      this.formTitle,
      h("div", {class: "fields"},
        h("label", {class: "field wide"}, h("span", {}, "Model"), this.model,
          h("small", {id: "acct-model-hint"}, "OpenRouter ID, like vendor/model")),
        h("label", {class: "field"}, h("span", {}, "Requests"), this.calls,
          h("small", {id: "acct-calls-hint"}, "1 to 1000"))),
      this.formHint,
      h("div", {class: "row-actions"}, this.reviewButton),
      this.reviewBox);
  }

  async open() {
    this.root.setAttribute("aria-busy", "true");
    try {
      const wire = await this.connect();
      if (this.closed) { await wire.close(); return; }
      this.wire = wire;
      this.unlisten = wire.listen?.(state => {
        if (this.wire !== wire) return;
        this.link = state;
        if (state === "open") this.read();
        this.paint();
      });
      this.link = wire.state?.() ?? "open";
      if (!this.onVisible) {
        this.onVisible = () => { if (this.doc.visibilityState === "visible") this.read(); };
        this.doc.addEventListener("visibilitychange", this.onVisible);
      }
      await this.read();
    } catch (error) {
      this.link = "closed";
      this.fail(error, "Accounts could not be reached. Check the address and sign in again.");
    } finally {
      this.root.removeAttribute("aria-busy");
      this.schedule();
      this.paint();
    }
  }

  // A closed wire does not come back by itself. Drop it and connect again.
  async retry() {
    if (this.opening || this.closed) return;
    this.opening = true;
    this.refresh.disabled = true;
    this.alert.hidden = true;
    this.link = "connecting";
    const old = this.wire;
    this.wire = null;
    this.unlisten?.();
    this.unlisten = null;
    this.paint();
    try {
      await old?.close();
    } catch {}
    try { await this.open(); } finally { this.opening = false; if (!this.closed) this.refresh.disabled = false; }
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.unlisten?.();
    if (this.onVisible) this.doc.removeEventListener("visibilitychange", this.onVisible);
    this.root.replaceChildren();
    const wire = this.wire;
    this.wire = null;
    return wire?.close();
  }

  schedule() {
    clearTimeout(this.timer);
    if (this.closed || !this.poll) return;
    this.timer = setTimeout(async () => {
      if (this.doc.visibilityState !== "hidden" && !this.busy) await this.read();
      this.schedule();
    }, this.poll);
  }

  async call(name, argument) {
    if (!this.wire) throw problem("unavailable", "Accounts is not connected.");
    return decodeStatus(await this.wire.call(name, argument));
  }

  // Only the newest read may paint, and never over a newer generation.
  async read(manual = false) {
    if (!this.wire || this.closed || this.busy) return;
    const seq = ++this.seq;
    if (manual) this.refresh.disabled = true;
    try {
      const status = await this.call("status", undefined);
      if (seq !== this.seq || this.closed) return;
      this.accept(status);
      this.alert.hidden = true;
    } catch (error) {
      if (seq === this.seq && !this.closed) this.fail(error, "Could not read the allowance.");
    } finally {
      if (manual) this.refresh.disabled = false;
      if (!this.closed) this.paint();
    }
  }

  accept(status) {
    if (this.status && status.generation < this.status.generation) return;
    const moved = this.status && status.generation !== this.status.generation;
    this.status = status;
    this.checkedAt = new Date();
    if (moved && (this.review || this.dropping != null)) {
      this.review = null;
      this.dropping = null;
      this.say("The allowance changed while you were reviewing. Check it and review again.");
    }
    this.settle(status);
    if (this.model && !this.model.value && this.doc.activeElement !== this.model) this.model.value = status.model;
  }

  // A lost configure reply is settled only by the saved generation. While it
  // is unchanged the edit may still land. Once it moves, the edit can no
  // longer apply, but a matching allowance may also have come from elsewhere.
  settle(status) {
    const u = this.unsure;
    if (!u) return;
    const at = clock.format(this.checkedAt);
    if (status.generation === u.expected) {
      this.say("Your " + u.label + " was not confirmed and is not applied as of " + at +
        ". It may still apply. Check again before changing anything.");
      return;
    }
    this.unsure = null;
    this.say(status.generation === u.expected + 1 && u.matches(status)
      ? "The allowance now matches your " + u.label + ". Accounts did not confirm that this page applied it."
      : "Your " + u.label + " was not confirmed and can no longer apply. The allowance changed. Check it below.");
  }

  fail(error, fallback) {
    const known = typeof error?.code === "string" && error instanceof Error;
    this.alert.textContent = known && error.message ? error.message : fallback;
    this.alert.hidden = false;
  }

  say(text) { this.notice.textContent = text; }

  edited() {
    if (this.review) { this.review = null; this.paint(); }
  }

  async prepare() {
    if (this.busy || this.review) return;
    const model = this.model.value.trim();
    const calls = requests(this.calls.value);
    const bad = [];
    this.model.toggleAttribute("aria-invalid", !validModel(model));
    this.calls.toggleAttribute("aria-invalid", calls == null);
    if (!validModel(model)) bad.push("a model ID with exactly one “/” and only letters, digits, “.”, “-” or “_”");
    if (calls == null) bad.push("a whole number of requests from 1 to 1000");
    if (bad.length || !this.status) {
      this.formHint.textContent = this.status ? "Enter " + bad.join(" and ") + "." : "Wait for the current status first.";
      return;
    }
    this.formHint.textContent = "";
    const generation = this.status.generation;
    await this.submit("review", actions.allow(model, calls), saved => {
      this.review = {generation, model, calls, saved};
      return "";
    }, generation);
    if (this.review && !this.closed) this.reviewBox.querySelector(".primary")?.focus();
  }

  async submit(operation, act, done, expected, unsure) {
    if (this.busy || !this.status || this.closed || !this.form || this.link !== "open") return;
    if (expected !== this.status.generation) {
      this.review = null;
      this.dropping = null;
      this.say("The allowance changed. Check it and try again.");
      this.paint();
      return;
    }
    this.busy = true;
    this.seq++;
    const reviewing = operation === "review";
    this.say(reviewing ? "Checking allowance…" : "Saving…");
    this.paint();
    try {
      const status = await this.call(operation, {expected: BigInt(expected), action: act});
      if (this.closed) return;
      if (reviewing && status.generation !== expected) throw problem("stale", "The allowance changed during review.");
      if (!reviewing && (status.generation !== expected + 1 || !unsure.matches(status))) {
        throw problem("unknown_outcome", "The reply did not confirm the requested allowance.");
      }
      this.review = null;
      this.dropping = null;
      // A confirmed edit at the same generation means an unconfirmed one never applied.
      if (!reviewing) this.unsure = null;
      this.accept(status);
      this.alert.hidden = true;
      this.say(done(status));
      if (reviewing) this.settle(status);
    } catch (error) {
      if (this.closed) return;
      this.review = null;
      this.dropping = null;
      const refused = ["stale", "invalid", "forbidden"].includes(error?.code);
      if (error?.code === "stale") this.say("Someone else changed the allowance. Check the current status and review again. Nothing was applied.");
      else if (reviewing) this.say("Could not review the allowance. Nothing was applied." + (error?.code === "invalid" ? " " + error.message : ""));
      else if (refused) this.say("Accounts refused the change. Nothing was applied. " + error.message);
      else {
        // Never retried: the generation decides the outcome on a later read.
        this.unsure = {expected, ...unsure};
        this.say("Your " + unsure.label + " was not confirmed. Reading the current allowance…");
      }
      this.busy = false;
      await this.read();
    } finally {
      this.busy = false;
      if (!this.closed) this.paint();
    }
  }

  confirm() {
    const {model, calls, generation} = this.review;
    return this.submit("configure", actions.allow(model, calls),
      s => "Enabled " + number.format(s.limit) + " requests to " + s.model + ".", generation,
      {label: "allowance of " + number.format(calls) + " requests to " + model,
        matches: s => s.state === "Enabled" && s.model === model && s.limit === calls});
  }

  change(action, label, state, done, s) {
    return this.submit("configure", actions[action](), () => done, s.generation,
      {label, matches: next => next.state === state && next.model === s.model &&
        (state === "Disconnected" || next.limit === s.limit)});
  }

  controlButtons(s, asking) {
    if (!this.form || s.state === "Disconnected") return [];
    const out = [];
    if (s.state === "Enabled") out.push(this.button("Pause", "secondary", () => this.change("pause", "pause", "Paused", "Paused. No new requests can start.", s)));
    if (s.state === "Paused") out.push(this.button("Resume", "secondary", () => this.change("resume", "resume", "Enabled", "Resumed.", s)));
    if (asking) {
      out.push(this.h("span", {class: "ask"}, "Disconnect and clear " + number.format(s.used) + " of " + number.format(s.limit) + " used?"),
        this.button("Cancel", "secondary", () => { this.dropping = null; this.paint(); }),
        this.button("Disconnect", "danger", () => this.change("disconnect", "disconnect", "Disconnected", "Disconnected. Agents can no longer spend.", s)));
    } else {
      out.push(this.button("Disconnect…", "secondary danger-text", () => { this.dropping = s.generation; this.paint(); }));
    }
    return out;
  }

  paint() {
    if (this.closed) return;
    const s = this.status;
    const label = {open: "Live", reconnecting: "Reconnecting", closed: "Offline", connecting: "Connecting"}[this.link] ?? "Offline";
    this.live.textContent = label;
    const method = this.doc.documentElement.dataset.personal === "true" ? "your private network" : "a connection file";
    this.signIn.textContent = this.link === "open" && s ? "Signed in through " + method
      : this.link === "closed" ? "Sign-in unavailable" : "Checking sign-in…";
    this.live.dataset.live = this.link === "open" ? "yes" : this.link === "closed" ? "no" : "wait";
    this.checked.textContent = !this.checkedAt ? ""
      : (this.link === "open" ? "Checked " : "Not live · last checked ") + clock.format(this.checkedAt);
    if (!s) {
      this.badge.textContent = this.link === "closed" ? "Unavailable" : "Loading";
      this.badge.dataset.tone = "off";
      this.lede.textContent = this.link === "closed"
        ? "Status is unavailable until Accounts is reachable." : "Reading the allowance…";
      this.facts.hidden = this.meter.hidden = this.controls.hidden = true;
      if (this.form) this.form.hidden = true;
      return;
    }
    const writable = this.who.owner && this.link === "open" && !this.busy;
    const remaining = s.limit - s.used;
    const available = this.who.providerReady;
    this.badge.textContent = available ? {Enabled: remaining ? "Active" : "Used up", Paused: "Paused", Disconnected: "Off"}[s.state] : "Unavailable";
    this.badge.dataset.tone = available && remaining && this.link === "open" ? (s.state === "Enabled" ? "on" : "wait") : "off";
    this.lede.textContent = !available
      ? (s.state === "Disconnected" ? "No allowance is set." : "This saved allowance cannot be used while OpenRouter is unavailable.")
      : s.state === "Disconnected"
      ? (this.who.owner
        ? "No allowance. Agents cannot reach OpenRouter through Accounts until you allow a model and a request cap."
        : "Sending is off. The owner hasn’t enabled a model for agents.")
      : s.state === "Paused"
        ? "Paused. Agents cannot spend requests until the allowance is resumed."
        : remaining === 0
          ? "Allowance used up. Agents cannot spend more until a new allowance is set."
          : "Agents may make up to " + number.format(remaining) + " more " + (remaining === 1 ? "request" : "requests") + " with this model.";
    if (this.link !== "open") this.lede.textContent = (this.link === "closed" ? "Offline. " : "Reconnecting. ") +
      "Showing the allowance as last read at " + clock.format(this.checkedAt) + ". " + this.lede.textContent;

    const rows = s.state === "Disconnected" ? [] : [
      ...(!available ? [["Saved state", s.state]] : []),
      ["Model", s.model],
      ["Used", number.format(s.used) + " of " + number.format(s.limit)],
      ["Remaining", number.format(remaining)],
    ];
    this.facts.replaceChildren(...rows.flatMap(([k, v]) => [this.h("dt", {}, k), this.h("dd", {}, v)]));
    this.facts.hidden = !rows.length;
    this.meter.hidden = s.state === "Disconnected";
    this.meter.setAttribute("aria-valuemax", s.limit);
    this.meter.setAttribute("aria-valuenow", s.used);
    this.meter.setAttribute("aria-valuetext", s.used + " of " + s.limit + " requests used");
    this.bar.style.width = (s.limit ? Math.round(1000 * s.used / s.limit) / 10 : 0) + "%";
    this.meter.dataset.full = remaining === 0 ? "yes" : "no";

    // Rebuild controls only when their meaning changes, so a poll keeps focus.
    const asking = this.dropping === s.generation;
    const key = [s.state, asking, s.generation].join("|");
    if (key !== this.controlsKey) {
      this.controlsKey = key;
      this.controls.replaceChildren(...this.controlButtons(s, asking));
    }
    for (const b of this.controls.querySelectorAll("button")) b.disabled = !writable;
    this.controls.hidden = !this.controls.childElementCount;

    if (this.form) {
      this.form.hidden = false;
      const replacing = s.state !== "Disconnected";
      this.formTitle.textContent = replacing ? "Replace allowance" : "Allow requests";
      this.model.disabled = this.calls.disabled = this.reviewButton.disabled = !writable;
      if (this.link !== "open") this.formHint.textContent = this.link === "closed"
        ? "Changes are off while Accounts is offline. Use Refresh status to reconnect."
        : "Changes are off until Accounts reconnects.";
      else if (/^Changes are off/.test(this.formHint.textContent)) this.formHint.textContent = "";
      this.reviewButton.hidden = !!this.review;
      const r = this.review;
      this.reviewBox.hidden = !r;
      if (r && r !== this.shownReview) {
        this.reviewBox.replaceChildren(
          this.h("p", {class: "confirm"}, "Allow up to ", this.h("strong", {}, number.format(r.calls) + (r.calls === 1 ? " request" : " requests")),
            " to ", this.h("code", {}, r.model), " via OpenRouter."),
          this.h("p", {class: "hint"}, replacing
            ? "This replaces " + r.saved.model + " (" + r.saved.state.toLowerCase() + ", " + number.format(r.saved.used) +
              " of " + number.format(r.saved.limit) + " used) and starts a new count at 0. Agents can start spending as soon as you confirm."
            : "Agents can start spending as soon as you confirm."),
          this.h("div", {class: "row-actions"},
            this.button("Back", "secondary", () => { this.review = null; this.paint(); this.model.focus(); }),
            this.button("Confirm and enable", "primary", () => this.confirm())));
      }
      if (!r) this.reviewBox.replaceChildren();
      this.shownReview = r;
      for (const b of this.reviewBox.querySelectorAll("button")) b.disabled = !writable;
    }
  }
}
