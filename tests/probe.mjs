import assert from "node:assert/strict";
import {controls} from "../web/pages/lib/ui.js";

export function probe(title) {
  let screen, handlers;
  const controller = controls(title, (value, bound) => { screen = value; handlers = bound; });
  const groups = () => screen ? [...screen.main, ...screen.side] : [];
  const parts = () => groups().flatMap(g => g.parts);
  function event(part, value) {
    const change = {revision:screen.revision, key:part.key, text:value === undefined ? {tag:"None"} : {tag:"Some", value}};
    return () => controller.dispatch([change]);
  }
  function find(name) {
    const item = parts().find(p => p.name === name && p.key);
    if (!item) return;
    return {...item, click:event(item), edit:value => event(item, value)(), href:handlers.get(item.key)?.href};
  }
  function press(name) {
    const part = find(name);
    assert.ok(part && !part.disabled, name + " must be available");
    part.click();
  }
  return {
    draw:controller.draw, close() { controller.close(); screen = null; },
    groups, parts, find, press,
    focus:() => parts().find(p => p.key && p.key === screen.focus)?.name,
    role:kind => parts().filter(p => p.kind.tag === kind),
    all:() => parts().map(p => [p.text,p.value].join(" ")).join(" "),
  };
}
