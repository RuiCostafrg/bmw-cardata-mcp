// Local check with a fake broker on loopback. Needs WRANGLER_JS. CONFIG selects another
// Wrangler file and OFFSET moves the ports, so that several versions can run at once.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const started = Date.now();
const offset = Number(process.env.OFFSET ?? 0);
const [brokerPort, port, inspector] = [18887, 18798, 19798].map(x => x + offset * 20);
const log = (...args) => console.log(((Date.now() - started) / 1000).toFixed(1).padStart(5), ...args);
const state = mkdtempSync(join(tmpdir(), "lease-"));
const accounts = Object.fromEntries(["a", "b"].map(x => [x, { connects: 0, disconnects: 0, pings: 0, socket: null }]));
const text = value => Buffer.concat([Buffer.from([value.length >> 8, value.length & 255]), Buffer.from(value)]);
const publish = (name, sequence, type = 0x30) => {
  const body = Buffer.concat([text("local/" + name), Buffer.from(sequence + " " + Date.now())]);
  accounts[name].socket.write(Buffer.concat([Buffer.from([type, body.length]), body]));
};

const broker = createServer(socket => {
  let account;
  let pending = Buffer.alloc(0);
  socket.on("error", () => {});
  socket.on("close", () => { if (account?.socket === socket) account.socket = null; });
  socket.on("data", chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2 && pending.length >= pending[1] + 2) {
      const frame = pending.subarray(0, pending[1] + 2);
      pending = pending.subarray(frame.length);
      if (frame[0] === 0x10) socket.write(Buffer.from([0x20, 2, 0, 0]));
      else if (frame[0] === 0x82) {
        const topic = frame.subarray(6, -1).toString();
        assert.match(topic, /^local\/[ab]$/);
        account = accounts[topic.at(-1)];
        assert.equal(account.socket, null, "two sessions for one account");
        account.connects++;
        account.socket = socket;
        log("session", topic);
        socket.write(Buffer.from([0x90, 3, 0, 1, 0]));
      } else if (frame[0] === 0xc0) { account.pings++; socket.write(Buffer.from([0xd0, 0])); }
      else if (frame[0] === 0xe0) { account.disconnects++; log("DISCONNECT"); }
      else assert.fail("unexpected frame " + frame.toString("hex"));
    }
  });
});

let wrangler;
async function start() {
  const vars = {
    PROBE_TOKEN: "local", BROKER_HOST: "127.0.0.1", BROKER_PORT: brokerPort, BROKER_TLS: "off", TOPIC_PREFIX: "local",
    KEEP_ALIVE_SECONDS: 2, LEASE_MS: 25000, SHORT_LEASE_MS: 2000, WATCH_MS: 4000,
  };
  wrangler = spawn(process.execPath, [process.env.WRANGLER_JS, "dev", ...(process.env.CONFIG ? ["-c", process.env.CONFIG] : []), "--local", "--ip", "127.0.0.1", "--port", String(port),
    "--inspector-port", String(inspector), "--persist-to", state, ...Object.entries(vars).flatMap(([k, v]) => ["--var", k + ":" + v])],
    { detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: "false" }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const ready = new Promise((resolve, reject) => {
    const read = chunk => { output += chunk; if (output.includes("Ready on")) resolve(); };
    wrangler.stdout.on("data", read);
    wrangler.stderr.on("data", read);
    wrangler.once("exit", () => reject(new Error(output)));
  });
  ready.catch(() => {});
  await ready;
  log("worker ready");
}
async function kill() {
  const gone = once(wrangler, "exit");
  process.kill(-wrangler.pid, "SIGKILL");
  await gone;
}
async function call(path, token = "local") {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { "x-probe-token": token }, signal: AbortSignal.timeout(15000) });
  return { status: response.status, body: await response.text() };
}
async function until(what, check, milliseconds) {
  const deadline = Date.now() + milliseconds;
  while (!check()) { assert.ok(Date.now() < deadline, "timed out: " + what); await sleep(50); }
}
const { a, b } = accounts;

broker.listen(brokerPort, "127.0.0.1");
await once(broker, "listening");
try {
  await start();
  assert.equal((await call("/a/use", "wrong")).status, 404);
  assert.equal((await call("/c/use")).status, 404);
  assert.deepEqual([a.connects, b.connects], [0, 0], "nothing may connect before a user does");

  // Taken before the request, so the lease cannot end earlier than this plus 25 seconds.
  const leased = Date.now();
  const first = await Promise.all(["/a/use", "/a/use", "/b/use", "/b/use"].map(x => call(x)));
  for (const x of first) assert.match(x.body, /^\w{8} up none$/);
  assert.deepEqual([a.connects, b.connects], [1, 1]);
  publish("a", 1);
  publish("b", 2);
  publish("b", 99, 0x31);
  await sleep(500);
  assert.match((await call("/a/log")).body, / reading 1 /);
  const logB = (await call("/b/log")).body;
  assert.match(logB, / reading 2 /);
  assert.doesNotMatch(logB, / reading 99 /, "retained message accepted");

  log("kill the runtime inside the lease");
  await kill();
  await until("sockets to close", () => !a.socket && !b.socket, 3000);
  await start();
  await until("a to reconnect from its alarm", () => a.connects === 2, 9000);
  assert.ok(Date.now() < leased + 25000);
  assert.equal(b.connects, 1, "b has no regular alarm");
  publish("a", 3);

  await until("lease of a to end", () => a.disconnects === 1 && !a.socket, 30000);
  assert.ok(Date.now() >= leased + 25000);
  log("lease ended");
  await sleep(5000);
  assert.deepEqual([a.connects, b.connects], [2, 1], "reconnected without a user");

  const back = await call("/a/short");
  assert.match(back.body, /^\w{8} up 3 \d+$/, "saved reading missing");
  assert.equal(a.connects, 3);
  await until("short lease to end", () => a.disconnects === 2 && !a.socket, 6000);
  console.log((await call("/a/log")).body);
  log("passed");
} finally {
  try { await kill(); } catch {}
  broker.close();
  rmSync(state, { recursive: true });
}
