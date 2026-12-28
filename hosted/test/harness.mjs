// Local Wrangler with a fake BMW on loopback. No real account is used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeBmw } from "./fake-bmw.mjs";
import { createServer as createTcp } from "node:net";
import { fakeMqtt } from "./fake-mqtt.mjs";

const port = Number(process.env.TEST_PORT ?? 8791), inspector = port + 1000, bmwPort = port + 1, mqttPort = port + 2;
const origin = `http://localhost:${port}`;
const redirectUri = "https://claude.ai/api/mcp/auth_callback";
// People, their invites and their BMW accounts.
const owner = "11111111-1111-4111-8111-111111111111", friend = "22222222-2222-4222-8222-222222222222";
const ownerClient = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", friendClient = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ownerCode = "owner-code2-34567-89abc", friendCode = "frien-dcode-23456-789ab";
const invites = { owner: "me:" + ownerCode, friend: "friend:" + friendCode, both: `me:${ownerCode}, friend:${friendCode}` };
const people = {
  [owner]: { cars: ["WBAOWNER000001111"], distance: "111111", model: "owner-model" },
  [friend]: { cars: ["WBAFRIEND00002222"], distance: "222222", model: "friend-model" },
};
const bmw = fakeBmw(people, [ownerClient, friendClient]);
const mqtt = fakeMqtt(bmw.streamUser);
const tcp = createTcp(socket => {
  const connection = mqtt.accept(data => socket.write(data), () => socket.destroy());
  socket.on("data", connection.data).on("close", connection.closed).on("error", () => {});
});
const state = mkdtempSync(join(tmpdir(), "hosted-"));
const s256 = value => createHash("sha256").update(value).digest("base64url");
const started = Date.now();
let checks = 0;
const ok = name => console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(5)} ok ${++checks} ${name}`);

const fake = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const [status, value] = bmw.answer(request.method, request.url, request.headers, body);
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
});

let worker;
async function start(allowed) {
  const vars = { PUBLIC_ORIGIN: origin, INVITES: allowed, TEST_BMW_ORIGIN: `http://127.0.0.1:${bmwPort}`, TEST_MQTT: `127.0.0.1:${mqttPort}`, TEST_LEASE: process.env.TEST_LEASE ?? "0" };
  worker = spawn(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "dev", "--local", "--ip", "127.0.0.1", "--port", String(port),
    "--inspector-port", String(inspector), "--persist-to", state, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])],
    { detached: true, stdio: ["ignore", "pipe", "pipe"], 
    // The local trace store ignores the "observability" setting that turns tracing off on Cloudflare.
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", X_LOCAL_OBSERVABILITY: "false" } });
  let output = "";
  await new Promise((resolve, reject) => {
    const read = chunk => { output += chunk; if (output.includes("Ready on")) resolve(); };
    worker.stdout.on("data", read);
    worker.stderr.on("data", read);
    worker.once("exit", () => reject(new Error(output)));
  });
}
async function stop() {
  const gone = once(worker, "exit");
  try { process.kill(-worker.pid, "SIGKILL"); } catch { return; }
  await gone;
}

const post = (path, form, headers = {}) => fetch(origin + path, { method: "POST", body: new URLSearchParams(form), redirect: "manual", headers });
const register = (redirects, extra = {}) => fetch(origin + "/oauth/register", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ client_name: "<script>alert(1)</script>", redirect_uris: redirects, token_endpoint_auth_method: "none", ...extra }),
});
// A browser with its own cookies.
function browser() {
  const jar = new Map();
  return async (url, form) => {
    const response = await fetch(url, { redirect: "manual", ...(form && { method: "POST", body: new URLSearchParams(form) }),
      headers: { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    for (const cookie of response.headers.getSetCookie()) {
      assert.match(cookie, /^__Host-.*HttpOnly/i);
      assert.match(cookie, /Secure/i);
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie);
      if (value && !/max-age=0/i.test(cookie)) jar.set(name, value); else jar.delete(name);
    }
    return response;
  };
}
function authorizeUrl(clientId, changes = {}) {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, state: "client-state",
    scope: "cardata:read", code_challenge: s256(verifier), code_challenge_method: "S256", resource: origin + "/mcp" });
  for (const [key, value] of Object.entries(changes)) if (value === null) query.delete(key); else query.set(key, value);
  return { url: `${origin}/authorize?${query}`, verifier };
}
async function consent(visit, url, fields = {}) {
  const page = await visit(url), html = await page.text();
  assert.equal(page.status, 200, html);
  const handle = /name="handle" value="([^"]+)"/.exec(html)[1];
  return { page, html, handle, next: await visit(origin + "/authorize", { handle, decision: "approve", invite: ownerCode, client_id: ownerClient, ...fields }) };
}
/** Reads the page that shows the BMW code. */
async function bmwStep(response) {
  const html = await response.text();
  assert.equal(response.status, 200, html);
  assert.match(html, /href="https:&#47;&#47;customer|href="https:\/\/customer\.bmwgroup\.com/);
  return { html, code: /class="code">([^<]+)</.exec(html)[1], back: `${origin}/finish?state=${encodeURIComponent(/name="state" value="([^"]+)"/.exec(html)[1])}` };
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
/** BMW asks apps to wait 5 seconds before they check whether the person has approved. */
const bmwDelay = () => pause(5200);
async function signIn(clientId, id = owner, fields = id === friend ? { invite: friendCode, client_id: friendClient } : {}) {
  const visit = browser(), { url, verifier } = authorizeUrl(clientId);
  const { code, back } = await bmwStep((await consent(visit, url, fields)).next);
  bmw.approve(code, id);
  await bmwDelay();
  return { verifier, response: await visit(back) };
}
const exchange = (clientId, code, verifier) => post("/oauth/token",
  { grant_type: "authorization_code", client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier, resource: origin + "/mcp" });
const mcp = (token, headers = {}) => fetch(origin + "/mcp", {
  method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token && { Authorization: "Bearer " + token }), ...headers },
});

async function tokenFor(clientId, id, fields) {
  const { response, verifier } = await signIn(clientId, id, fields);
  const code = new URL(response.headers.get("Location")).searchParams.get("code");
  return (await (await exchange(clientId, code, verifier)).json()).access_token;
}

/** Runs one test file against a fresh Worker. */
async function run(test) {
  fake.listen(bmwPort, "127.0.0.1");
  await once(fake, "listening");
  tcp.listen(mqttPort, "127.0.0.1");
  await once(tcp, "listening");
  try {
    await test();
    console.log("passed", checks);
  } finally {
    if (worker) await stop();
    fake.close();
    tcp.close();
    rmSync(state, { recursive: true });
  }
}

export { mqtt, pause, bmw, bmwDelay, bmwStep, browser, authorizeUrl, consent, exchange, friend, friendClient, friendCode, invites, mcp, ok, origin, owner, ownerClient, ownerCode, people, port, post,
  redirectUri, register, run, signIn, start, state, stop, tokenFor };
