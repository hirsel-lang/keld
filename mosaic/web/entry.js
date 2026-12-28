import {mount} from "./app.js";

function failure(code, message) {
  return Object.assign(new Error(message), {code});
}

export function receivePort(win) {
  return new Promise((resolve, reject) => {
    const parent = win.parent;
    if (parent === win) return reject(failure("unavailable", "Open Mosaic from its host."));
    const timeout = setTimeout(() => {
      win.removeEventListener("message", accept);
      reject(failure("unavailable", "The host did not connect. Reopen Mosaic."));
    }, 12000);
    function accept(event) {
      if (event.source !== parent || event.data?.type !== "mosaic-connect" ||
          event.ports.length !== 1 || !(event.ports[0] instanceof MessagePort)) return;
      clearTimeout(timeout);
      win.removeEventListener("message", accept);
      resolve(event.ports[0]);
    }
    win.addEventListener("message", accept);
    parent.postMessage({type: "mosaic-ready"}, "*");
  });
}

export async function openBoard(port, timeout = 12000) {
  let serial = 0, board, stopped, watch;
  const pending = new Map();
  function stop(error) {
    if (stopped) return;
    stopped = error;
    const lost = failure("unavailable", "Mosaic disconnected.");
    for (const request of pending.values()) request.fail(lost);
    port.close();
    watch?.fail(error);
  }
  function send(op, args) {
    if (stopped) return Promise.reject(stopped);
    const write = op === "stroke" || op === "undo";
    const id = write ? Array.from(args.request, b => b.toString(16).padStart(2, "0")).join("") : "r" + ++serial;
    return new Promise((resolve, reject) => {
      if (pending.has(id)) return reject(failure("unknown_outcome", "Request in progress."));
      const timer = setTimeout(() => fail(failure("unavailable", "Mosaic did not answer.")), timeout);
      function done() {
        clearTimeout(timer);
        pending.delete(id);
      }
      function fail(error) {
        done();
        reject(write && error.code !== "forbidden" ? failure("unknown_outcome", "Stroke unconfirmed.") : error);
      }
      pending.set(id, {fail, reply(value) { done(); resolve(value); }});
      try { port.postMessage({id, op, args}); } catch (error) { fail(error); }
    });
  }
  const disconnected = () => stop(failure("unavailable", "Mosaic disconnected."));
  port.addEventListener("messageerror", disconnected);
  port.addEventListener("close", disconnected);
  port.onmessage = ({data}) => {
    if (stopped || !data) return;
    const error = data.error && failure(data.error.code, data.error.message);
    if (data.op === "board") {
      if (error) return stop(error);
      board = data.value;
      watch?.next(board);
      return;
    }
    const request = pending.get(data.id);
    if (error) request?.fail(error);
    else if (Object.hasOwn(data, "value")) request?.reply(data.value);
  };
  function close() {
    if (stopped) return;
    watch = null;
    try { port.postMessage({id: "r" + ++serial, op: "close", args: null}); }
    finally { disconnected(); }
  }
  try {
    const initial = await send("open", null);
    if (!initial?.board || (initial.role !== undefined && initial.role !== "owner")) {
      throw failure("unavailable", "Invalid board access.");
    }
    board ??= initial.board;
    return {
      role: initial.role,
      watchBoard(next, fail) {
        if (stopped) throw stopped;
        watch = {next, fail};
        next(board);
        return () => { watch = null; };
      },
      stroke: args => send("stroke", args),
      undo: args => send("undo", args),
      ...(initial.role === "owner" && {history: before => send("history", before)}),
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

if (typeof window !== "undefined") {
  const port = receivePort(window);
  const view = await mount(document.getElementById("app"), {open: async () => openBoard(await port)});
  window.addEventListener("pagehide", () => view.unmount(), {once: true});
}
