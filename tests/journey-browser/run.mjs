import assert from "node:assert/strict";
import {createInterface} from "node:readline";
import {session} from "./session.mjs";
import {address, scan} from "./qr.mjs";
import {draw, open} from "./mosaic.mjs";

const input = createInterface({input: process.stdin, crlfDelay: Infinity});
const lines = input[Symbol.asyncIterator]();
const join = process.argv[2] === "join";
try {
  await session(join ? "qr-join" : "draw", async (clients, step) => {
    step("input");
    assert.equal(process.argv.length, join ? 3 : 2);
    const links = JSON.parse((await lines.next()).value);
    const {ada, ben, jo} = clients;
    const owner = address(links.ada), guest = address(links.ben), mobile = address(links.jo);
    assert.equal(new Set([owner, guest, mobile]).size, 3);
    step("ada-open");
    await open(ada, owner);
    step("issuer-qr");
    const invitation = join ? await scan(ada, mobile) : mobile;
    assert.ok(invitation !== owner && invitation !== guest);
    step("jo-open");
    await open(jo, invitation, join);
    if (join) {
      step("driver-command");
      console.log("joined");
      const {value} = await lines.next();
      if (value === "stop") return;
      assert.equal(value, "continue");
    }
    step("ben-open");
    await open(ben, guest);
    await draw(clients, step);
  });
} finally {
  input.close();
  process.stdin.pause();
}
