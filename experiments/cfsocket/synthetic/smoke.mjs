import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";

async function exercise(swapped) {
  const peers = new Map();
  const live = new Set();
  const disconnected = new Set();
  const broker = createServer(socket => {
    live.add(socket);
    socket.on("error", error => {
      if (!swapped || error.code !== "ECONNRESET") throw error;
    });
    socket.on("close", () => live.delete(socket));
    socket.setTimeout(8000, () => socket.destroy());
    let pending = Buffer.alloc(0);
    let id;
    socket.on("data", chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 2 && pending.length >= pending[1] + 2) {
        const frame = pending.subarray(0, pending[1] + 2);
        pending = pending.subarray(frame.length);
        if (!id) {
          id = frame.subarray(14).toString("hex");
          assert.ok(id === "61" || id === "62");
          assert.equal(frame.toString("hex"), "100d00044d515454040200000001" + id);
          socket.write(Buffer.from("20020000", "hex"));
        } else if (!peers.has(id)) {
          assert.equal(frame.toString("hex"), "820600010001" + id + "00");
          peers.set(id, socket);
          socket.write(Buffer.from("9003000100", "hex"));
          // Force overlapping sessions and deliver in reverse account order.
          if (peers.size === 2) {
            peers.get(swapped ? "61" : "62").write(Buffer.from("30040001622a", "hex"));
            peers.get(swapped ? "62" : "61").write(Buffer.from("300400016111", "hex"));
          }
        } else {
          assert.equal(peers.get(id), socket);
          assert.equal(frame.toString("hex"), "e000");
          disconnected.add(id);
          socket.end();
          if (disconnected.size === 2) broker.emit("done");
        }
      }
    });
  });

  broker.listen(18884, "127.0.0.1");
  await once(broker, "listening");
  try {
    const signal = AbortSignal.timeout(12000);
    const done = swapped ? null : once(broker, "done", { signal });
    async function check(account, expected) {
      const response = await fetch("http://127.0.0.1:18794/" + account,
        { signal, redirect: "error" });
      const body = await response.text();
      console.log(account, response.status, body);
      assert.equal(response.status, swapped ? 502 : 200);
      assert.equal(body, swapped ? "Unexpected MQTT fixture frame" : expected);
    }
    await Promise.all([done, check("a", "17"), check("b", "42")]);
  } finally {
    for (const socket of live) socket.destroy();
    await new Promise(resolve => broker.close(resolve));
  }
}

await exercise(false);
await exercise(true);
