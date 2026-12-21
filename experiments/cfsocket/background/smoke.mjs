import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

const idleSeconds = Number(process.env.IDLE ?? 6);
const started = Date.now();
const log = (...args) => console.log(((Date.now() - started) / 1000).toFixed(1).padStart(5), ...args);
const accounts = {
  a: { hex: "61", connects: 0, subscribes: 0, pings: 0, socket: null, silent: false },
  b: { hex: "62", connects: 0, subscribes: 0, pings: 0, socket: null, silent: false },
};
const live = new Set();
const publish = (account, value) =>
  account.socket.write(Buffer.from([0x30, 4, 0, 1, parseInt(account.hex, 16), value]));

const broker = createServer(socket => {
  live.add(socket);
  let account;
  let pending = Buffer.alloc(0);
  socket.on("error", error => log("broker socket error", account?.hex, error.code));
  // MQTT brokers drop a client after 1.5 times its keep-alive.
  socket.setTimeout(3000, () => { log("keep-alive missed", account?.hex); socket.destroy(); });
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
        assert.equal(hex, "100d00044d515454040200020001" + account.hex);
        assert.equal(account.socket, null, "two sessions for one account");
        account.connects++;
        account.silent = false;
        account.socket = socket;
        log("CONNECT", account.hex);
        socket.write(Buffer.from("20020000", "hex"));
      } else if (frame[0] === 0x82) {
        assert.equal(hex, "820600010001" + account.hex + "00");
        account.subscribes++;
        socket.write(Buffer.from("9003000100", "hex"));
      } else {
        assert.equal(hex, "c000");
        account.pings++;
        if (!account.silent) socket.write(Buffer.from("d000", "hex"));
      }
    }
  });
});

const signal = AbortSignal.timeout(55000);
async function call(name) {
  const response = await fetch("http://127.0.0.1:18796/" + name, { signal, redirect: "error" });
  const body = await response.text();
  log(name, response.status, body);
  assert.equal(response.status, 200);
  const [instance, state, opens, count, last, age] = body.split(" ");
  return { instance, state, opens: +opens, count: +count, last: +last, age: +age };
}
async function until(what, check, milliseconds = 6000) {
  const deadline = Date.now() + milliseconds;
  while (!check()) {
    assert.ok(Date.now() < deadline, "timed out waiting for " + what);
    await sleep(50, null, { signal });
  }
}
const counts = () => Object.values(accounts).map(x => [x.connects, x.subscribes]);

broker.listen(18886, "127.0.0.1");
await once(broker, "listening");
try {
  let first = await Promise.all(["a", "a", "b", "b"].map(call));
  if (first.some(x => x.state !== "up")) {
    // Objects from an earlier run may still be waiting to retry.
    await until("old objects to reconnect", () => accounts.a.subscribes && accounts.b.subscribes);
    await sleep(200);
    first = await Promise.all(["a", "a", "b", "b"].map(call));
  }
  assert.deepEqual(first.map(x => x.state), ["up", "up", "up", "up"]);
  assert.deepEqual(counts(), [[1, 1], [1, 1]]);
  assert.notEqual(first[0].instance, first[2].instance);

  // No request is active from here. Pings and readings must work on their own.
  log("idle", idleSeconds, "s");
  const before = [accounts.a.pings, accounts.b.pings];
  await sleep(idleSeconds * 500, null, { signal });
  publish(accounts.a, 17);
  publish(accounts.b, 42);
  await sleep(idleSeconds * 500, null, { signal });
  const pings = [accounts.a.pings - before[0], accounts.b.pings - before[1]];
  log("pings while idle", ...pings);
  for (const n of pings) assert.ok(n >= idleSeconds - 2, "background pings missing");
  const [a, b] = await Promise.all(["a", "b"].map(call));
  assert.deepEqual([a.last, a.count - first[0].count], [17, 1]);
  assert.deepEqual([b.last, b.count - first[2].count], [42, 1]);
  // An age near zero would mean that the request itself read the message.
  for (const x of [a, b])
    assert.ok(x.age > idleSeconds * 400 && x.age < idleSeconds * 700, "reading age " + x.age);
  assert.deepEqual([a.instance, b.instance], [first[0].instance, first[2].instance]);
  assert.deepEqual(counts(), [[1, 1], [1, 1]]);

  log("drop a with no request active");
  accounts.a.socket.destroy();
  await until("a to reconnect", () => accounts.a.subscribes === 2);
  publish(accounts.a, 18);

  log("stop answering b's pings");
  accounts.b.silent = true;
  await until("b to reconnect", () => accounts.b.subscribes === 2);
  publish(accounts.b, 43);
  await sleep(500);

  const [a2, b2] = await Promise.all(["a", "b"].map(call));
  assert.deepEqual([a2.state, a2.last, a2.count - a.count], ["up", 18, 1]);
  assert.deepEqual([b2.state, b2.last, b2.count - b.count], ["up", 43, 1]);
  assert.deepEqual([a2.instance, b2.instance], [a.instance, b.instance]);
  assert.deepEqual(counts(), [[2, 2], [2, 2]]);
  log("passed");
} finally {
  for (const socket of live) socket.destroy();
  await new Promise(resolve => broker.close(resolve));
}
