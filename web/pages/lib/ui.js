export const text = (text, kind = "Body") => text && {kind, text};
export const heading = title => text(title, "Heading");
export const caption = value => text(value, "Caption");
export const button = (text, run, opts = {}) => ({kind: "Button", text, run, ...opts});
export const link = (text, href, name = text) => href && button(text, () => location.assign(href), {kind: "Link", href, name, id: href + name});
export const field = (name, value, edit, opts = {}) => ({kind: "Input", name, value, edit, ...opts});
export const group = (kind, label, ...parts) => ({kind, label, parts: parts.flat().filter(Boolean)});
export const stack = (...parts) => group("Stack", "", ...parts);
export const actions = (...parts) => group("Actions", "", ...parts);
export const card = (name, ...parts) => group("Card", name, ...parts);

export function controls(title, present) {
  let next = 10, revision = 0, closed = false, bound = new Map(), ids = new Map();
  function draw({side = [], main, dialog = "", list = false, focus, escape}) {
    if (closed) return;
    const handlers = new Map(), keys = new Map(), counts = new Map();
    let focused = 0;
    function project(groups) {
      return groups.flat().filter(g => g && g.parts.length).map(g => ({
        kind: {tag:g.kind}, label:g.label,
        parts: g.parts.map(part => {
          const {kind, text = "", name = text, value = "", disabled = false, active = false} = part;
          let key = 0;
          if (part.run || part.edit) {
            const id = JSON.stringify([kind, part.id ?? name]);
            const count = counts.get(id) ?? 0;
            counts.set(id, count + 1);
            const ref = id + count;
            key = ids.get(ref) ?? next++;
            keys.set(ref, key);
            handlers.set(key, part);
            if (focus === name || focus && focus === part.id) focused = key;
          }
          return {kind:{tag:kind}, key, name, text, value, active:!!active, disabled:!!disabled};
        }),
      }));
    }
    const screen = {title, side:project(side), main:project(main), dialog, list_open:list,
      focus:focused, revision:++revision, dark:false};
    if (escape) handlers.set(0, {run:escape});
    bound = handlers;
    ids = keys;
    present(screen, handlers);
  }
  function dispatch(changes) {
    const seen = revision, current = bound;
    for (const change of changes) {
      if (closed || change.revision !== seen && change.text?.tag !== "Some") continue;
      const item = current.get(change.key);
      if (!item || item.disabled) continue;
      if (change.text?.tag === "Some") item.edit?.(change.text.value);
      else {
        item.run?.();
        break;
      }
    }
  }
  return {draw, dispatch, close() { closed = true; bound.clear(); }};
}

function touchScroll(canvas, signal) {
  let drag;
  canvas.addEventListener("pointerdown", e => {
    if (e.pointerType === "touch") drag = {id:e.pointerId, x:e.clientX, y:e.clientY, moved:false};
  }, {signal});
  canvas.addEventListener("pointermove", e => {
    if (!drag || drag.id !== e.pointerId) return;
    const deltaY = drag.y - e.clientY;
    if (!drag.moved && Math.abs(deltaY) < 8) return;
    drag.moved = true;
    canvas.dispatchEvent(new WheelEvent("wheel", {clientX:drag.x, clientY:drag.y, deltaY}));
    drag.y = e.clientY;
  }, {signal});
  function end(e) {
    if (!drag || drag.id !== e.pointerId) return;
    const cancel = drag.moved || e.type === "pointercancel";
    drag = null;
    if (cancel && e.type === "pointerup") {
      e.stopImmediatePropagation();
      canvas.dispatchEvent(new PointerEvent("pointercancel", {pointerId:e.pointerId, isPrimary:true}));
    }
  }
  canvas.addEventListener("pointerup", end, {signal, capture:true});
  canvas.addEventListener("pointercancel", end, {signal});
}

export async function renderer(name) {
  const asset = path => new URL("../" + path, import.meta.url).href;
  const [{mountHirselApp}, {unwrapOutcome}, {load}, {digest}] = await Promise.all([
    import("../ui/host/web/host.js"), import("../ui/host/web/outcome.js"),
    import("../ui/" + name + "/index.js"), import("../ui/" + name + "/artifact.js"),
  ]);
  return {
    unwrapOutcome,
    mount: options => mountHirselApp({
      ...options,
      sdkModule: {load: source => load(source, {digest})},
      wasmUrl: asset("ui/" + name + "/compute.wasm"),
      shaderBaseUrl: asset("ui/host/web/shaders"),
      fonts: ["Geist-Regular.ttf", "Geist-SemiBold.ttf"].map(name => asset("fonts/" + name)),
    }),
  };
}

export function browser(root, title) {
  const life = new AbortController();
  const {signal} = life;
  const canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "application");
  canvas.setAttribute("aria-label", title);
  const a11yRoot = document.createElement("div");
  const imeInput = document.createElement("textarea");
  imeInput.tabIndex = -1;
  imeInput.setAttribute("aria-hidden", "true");
  const notice = document.createElement("p");
  notice.setAttribute("role", "status");
  notice.textContent = "Opening " + title + "…";
  root.replaceChildren(canvas, a11yRoot, imeInput, notice);
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;touch-action:none;display:block";
  a11yRoot.style.cssText = "position:fixed;inset:0;overflow:hidden;pointer-events:none;opacity:0";
  imeInput.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;border:0;padding:0;opacity:0;pointer-events:none";
  notice.style.cssText = "position:fixed;left:20px;bottom:20px;right:20px";
  touchScroll(canvas, signal);
  const mode = matchMedia("(prefers-color-scheme: dark)");
  let latest, runtime, update, links = new Map();
  const controller = controls(title, (screen, handlers) => {
    latest = screen;
    links = new Map([...handlers].filter(([, x]) => x.href).map(([key, x]) => [key, x.href]));
    update?.();
  });
  const fail = err => {
    if (signal.aborted) return;
    controller.close();
    runtime?.dispose();
    notice.setAttribute("role", "alert");
    notice.textContent = "Could not display " + title + ". Reload to try again.";
    console.error(err);
  };
  async function start() {
    const {mount, unwrapOutcome} = await renderer("page");
    if (signal.aborted) return;
    let limits, sent;
    runtime = await mount({
      canvas, a11yRoot, imeInput,
      setup(web, opts) {
        limits = opts;
        sent = latest;
        return web.present({...latest, dark:mode.matches}, limits);
      },
      afterStep(web) {
        if (signal.aborted) return;
        const changes = unwrapOutcome("activated", web.activated(limits));
        if (changes.length) controller.dispatch(changes);
        queueMicrotask(() => {
          if (signal.aborted || sent !== latest) return;
          notice.textContent = "";
          for (const node of a11yRoot.querySelectorAll('[role="link"]')) {
            const [key, revision] = node.hirselNode.revision;
            const href = revision === sent.revision && links.get(key);
            if (href) node.dataset.href = href;
            else delete node.dataset.href;
          }
          for (const node of a11yRoot.querySelectorAll('[role="status"],[role="alert"]')) {
            node.setAttribute("aria-live", node.role === "alert" ? "assertive" : "polite");
          }
        });
      },
      onStatus(message) { if (message.startsWith("Stopped:")) fail(new Error(message)); },
    });
    if (signal.aborted) return runtime.dispose();
    update = () => {
      if (signal.aborted) return;
      try {
        sent = latest;
        unwrapOutcome("present", runtime.web.present({...latest, dark:mode.matches}, limits));
        runtime.schedule();
      } catch (error) { fail(error); }
    };
    if (sent !== latest) update();
    mode.addEventListener("change", update, {signal});
    canvas.focus({preventScroll:true});
  }
  controller.draw({main:[stack(heading(title), text("Connecting…", "Status"))]});
  start().catch(fail);
  return {draw:controller.draw, close() {
    life.abort();
    runtime?.dispose();
    controller.close();
    root.replaceChildren();
  }};
}
