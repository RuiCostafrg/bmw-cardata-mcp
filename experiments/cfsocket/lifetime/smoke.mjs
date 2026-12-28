import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

// Idle gaps in seconds between two requests that must share one connection.
const gaps = (process.env.GAPS ?? "1,8").split(",").map(Number);
const started = Date.now();
const log = (...args) => console.log(((Date.now() - started) / 1000).toFixed(1).padStart(5), ...args);

const accounts = {
  a: { hex: "61", connects: 0, subscribes: 0, next: 10, socket: null },
  b: { hex: "62", connects: 0, subscribes: 0, next: 60, socket: null },
};
const live = new Set();
const publish = account => {
  const value = account.next++;
  account.socket.write(Buffer.from([0x30, 4, 0, 1, parseInt(account.hex, 16), value]));
  return value;
};

const broker = createServer(socket => {
  live.add(socket);
  let account;
  let pending = Buffer.alloc(0);
  socket.on("error", error => log("broker socket error", error.code));
  socket.on("close", () => {
    live.delete(socket);
    log("broker saw close", account?.hex);
    if (account?.socket === socket) account.socket = null;
  });
  socket.on("data", chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2 && pending.length >= pending[1] + 2) {
      const frame = pending.subarray(0, pending[1] + 2);
      pending = pending.subarray(frame.length);
      const hex = frame.toString("hex");
      if (frame[0] === 0x10) {
        assert.equal(account, undefined, "second CONNECT on one socket");
        account = Object.values(accounts).find(x => x.hex === hex.slice(-2));
        assert.equal(hex, "100d00044d515454040200000001" + account.hex);
        account.connects++;
        account.socket = socket;
        socket.write(Buffer.from("20020000", "hex"));
      } else if (frame[0] === 0x82) {
        assert.equal(hex, "820600010001" + account.hex + "00");
        account.subscribes++;
        socket.write(Buffer.from("9003000100", "hex"));
      } else {
        assert.equal(hex, "c000");
        publish(account);
        socket.write(Buffer.from("d000", "hex"));
      }
    }
  });
});

const signal = AbortSignal.timeout(55000);
async function call(name) {
  const response = await fetch("http://127.0.0.1:18795/" + name, { signal, redirect: "error" });
  const body = await response.text();
  log(name, response.status, body);
  const [instance, opens, ...rest] = body.split(" ");
  return { status: response.status, instance, opens: Number(opens), rest: rest.join(" ") };
}
const counts = () => Object.values(accounts).map(x => [x.connects, x.subscribes]);

broker.listen(18885, "127.0.0.1");
await once(broker, "listening");
try {
  // Two simultaneous first requests per account must still open one session each.
  const first = await Promise.all(["a", "a", "b", "b"].map(call));
  assert.deepEqual(first.map(x => x.status), [200, 200, 200, 200]);
  assert.deepEqual([first[0].rest, first[1].rest].sort(), ["10", "11"]);
  assert.deepEqual([first[2].rest, first[3].rest].sort(), ["60", "61"]);
  assert.deepEqual(counts(), [[1, 1], [1, 1]]);
  const instance = { a: first[0].instance, b: first[2].instance };
  // Not always 1. Objects from an earlier run may still be alive with a dead socket.
  const opens = { a: first[0].opens, b: first[2].opens };
  assert.notEqual(instance.a, instance.b);

  for (const gap of gaps) {
    log("idle", gap, "s");
    await sleep(gap * 500, null, { signal });
    // No request is active. Both connections must still be open to take a reading.
    assert.ok(accounts.a.socket && accounts.b.socket, "connection closed while idle");
    const pushed = { a: publish(accounts.a), b: publish(accounts.b) };
    await sleep(gap * 500, null, { signal });
    const both = await Promise.all(["a", "b"].map(async name => [name, await call(name)]));
    for (const [name, result] of both) {
      assert.equal(result.status, 200);
      assert.equal(result.instance, instance[name], "object was recreated");
      assert.equal(result.opens, opens[name]);
      assert.equal(result.rest, pushed[name] + "," + (pushed[name] + 1));
    }
    assert.deepEqual(counts(), [[1, 1], [1, 1]]);
  }

  // Control: drop A only. The counters must show A's reconnect and leave B alone.
  log("drop a");
  accounts.a.socket.destroy();
  await sleep(300);
  const [again, other] = await Promise.all([call("a"), call("b")]);
  assert.equal(again.status, 200);
  assert.equal(again.opens, opens.a + 1);
  assert.equal(other.status, 200);
  assert.equal(other.opens, opens.b);
  assert.deepEqual(counts(), [[2, 2], [1, 1]]);
  log("passed");
} finally {
  for (const socket of live) socket.destroy();
  await new Promise(resolve => broker.close(resolve));
}
