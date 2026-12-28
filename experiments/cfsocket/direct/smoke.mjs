import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";

async function check(path, status) {
  const response = await fetch("http://127.0.0.1:18793" + path, {
    redirect: "error", signal: AbortSignal.timeout(15000)
  });
  const body = await response.text();
  console.log(path, response.status, body.slice(0, 300));
  assert.equal(response.status, status);
  return body;
}

assert.equal(await check("/control", 200), "object ready");
let header = Buffer.alloc(0);
const listener = createServer(socket => {
  socket.setTimeout(5000, () => socket.destroy());
  socket.on("data", chunk => {
    header = Buffer.concat([header, chunk]);
    if (header.length >= 6) {
      console.log("TLS prefix", header.subarray(0, 6).toString("hex"));
      socket.destroy();
    }
  });
});
listener.listen(18883, "127.0.0.1");
await once(listener, "listening");
try {
  assert.match(await check("/probe", 502), /^(connect|await open):/);
  // TLS handshake record, major version 3, ClientHello message.
  assert.deepEqual([header[0], header[1], header[5]], [22, 3, 1]);
} finally {
  listener.close();
}
